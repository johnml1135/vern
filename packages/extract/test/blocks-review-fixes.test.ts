/** Regression tests for the problems the review of PR #508 found in the block reader (each follows the reviewer's reproduction). */
import { describe, expect, it } from "vitest";
import {
  blockFormatOf,
  drive,
  fwmdExtractor,
  jsonExtractor,
  markdownExtractor,
  readBlock,
  scanBlocks,
  stringSource,
  xmlExtractor,
} from "../src/index.ts";
import { exact, runSync, scanString, spySource } from "./block-helpers.ts";

const fwmd = blockFormatOf(fwmdExtractor);
const md = blockFormatOf(markdownExtractor);

const glossLines = (n: number) =>
  Array.from({ length: n }, (_, i) => `\\tx zorp${i} blento\n\\gl word ${i}\n`).join("");

describe("a gloss fence at the start of a file with a byte order mark", () => {
  it("reads its \\tx tiers as the whole file does (a fence over 16 KB is scanned by line)", () => {
    const text = `\uFEFF\`\`\`{.gloss}\n${glossLines(1000)}\`\`\`\n`;
    expect(text.length).toBeGreaterThan(16 * 1024);
    const { source, outline } = scanString(text, fwmd);
    expect(outline.blocks[0]?.shape).toBe("fence");
    const whole = fwmdExtractor.extract(text);
    expect(whole.spans.length).toBe(1000);
    const read = readBlock(source, outline, 0);
    expect(exact(read ?? { spans: [], diagnostics: [] })).toEqual(exact(whole));
  });
});

describe("Block.key names everything the reading depends on", () => {
  it("differs for front matter and for the same text where it is a heading", () => {
    const fm = "---\ntitle: a\n---\n";
    const first = scanString(fm, md);
    const later = scanString(`Para.\n\n${fm}`, md);
    const asFrontMatter = first.outline.blocks[0];
    const asHeading = later.outline.blocks.find((b) => b.start > 0 && b.start < 8);
    expect(asFrontMatter?.shape).toBe("front-matter");
    expect(asHeading).toBeDefined();
    expect(asHeading?.shape).toBeUndefined();
    // They read differently (nothing, and a Setext heading), so they must be named differently.
    expect(readBlock(first.source, first.outline, 0)?.spans).toHaveLength(0);
    expect(asHeading?.key).not.toBe(asFrontMatter?.key);
  });

  it("differs between two whole-file formats with the same text", () => {
    const text = '{"a":"Zorp blento quix"}';
    const json = scanString(text, blockFormatOf(jsonExtractor)).outline.blocks[0];
    const xml = scanString(text, blockFormatOf(xmlExtractor)).outline.blocks[0];
    expect(json?.key).not.toBe(xml?.key);
  });
});

describe("a front matter or a gloss fence that never closes does not make a read join the file", () => {
  const big = "zorp blento quix glarn mivu\n".repeat(700_000); // 19 MB

  it("fwmd: a huge front matter is scanned in steps and still gives its languages", () => {
    const text = `---\nfwmd: 1\nvernacular: tam\nanalysis: en\n${big}---\n\nText.\n`;
    const spy = spySource(text);
    const outline = runSync(scanBlocks(spy.source, fwmd));
    expect(outline?.vernacular).toBe("tam");
    expect(outline?.analysis).toBe("en");
    expect(outline?.blocks[0]?.shape).toBe("front-matter");
    expect(spy.longest).toBeLessThanOrEqual(33_792);
  }, 120_000);

  it("markdown: front matter that never closes is scanned to the end and is none", () => {
    const text = `---\n${big}`;
    const spy = spySource(text);
    const outline = runSync(scanBlocks(spy.source, md));
    expect(outline?.frontMatterEnd).toBe(0);
    expect(spy.longest).toBeLessThanOrEqual(33_792);
  }, 120_000);

  it("an unclosed gloss fence over 64 KB is not read unless asked: readBlock does not touch the text", () => {
    const text = `Intro.\n\n\`\`\`{.gloss}\n${glossLines(8000)}`;
    const { outline } = scanString(text, fwmd);
    const i = outline.blocks.findIndex((b) => b.shape === "fence");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(outline.blocks[i]?.oversize).toBe("block");
    const spy = spySource(text);
    const r = readBlock(spy.source, outline, i);
    expect(r?.skipped).toBe("block");
    expect(spy.calls).toBe(0);
    // Asked to, it is read, and equals what the whole file gives.
    const asked = readBlock(stringSource(text), outline, i, { checkAnyway: true });
    expect(asked?.spans).toHaveLength(8000);
  });

  it("a long fence that is not a gloss is still never read, and is not flagged", () => {
    const text = `\`\`\`\n${"code line\n".repeat(20_000)}`;
    const { outline } = scanString(text, fwmd);
    expect(outline.blocks[0]?.shape).toBe("fence");
    expect(outline.blocks[0]?.oversize).toBeUndefined();
  });
});

describe("link definitions reach a block that is read on request", () => {
  const defs = "[ref]: http://example.com\n";

  it("a line over 100 KB", () => {
    const line = `${"zorp [ref] blento ".repeat(7000)}quix`;
    const text = `Before.\n\n${line}\n\n${defs}`;
    const { source, outline } = scanString(text, md);
    const i = outline.blocks.findIndex((b) => b.oversize === "line");
    expect(outline.blocks[i]?.definitions).toEqual(["REF"]);
    const read = readBlock(source, outline, i, { checkAnyway: true });
    expect(read?.spans.map((s) => s.text).join(" ")).not.toContain("[ref]");
    expect(read?.spans.map((s) => s.text).join(" ")).toContain("zorp ref blento");
  });

  it("a block over 128 KB with no cut point", () => {
    const text = `- top [ref]\n${Array.from({ length: 14_000 }, (_, i) => `      - item ${i} [ref]`).join("\n")}\n\n${defs}`;
    const { source, outline } = scanString(text, md);
    const i = outline.blocks.findIndex((b) => b.oversize === "block");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(outline.blocks[i]?.definitions).toEqual(["REF"]);
    const read = readBlock(source, outline, i, { checkAnyway: true });
    expect(read?.spans.map((s) => s.text).join(" ")).not.toContain("[ref]");
  });
});

describe("small guards", () => {
  it("drive returns nothing when the signal aborts during the last step", async () => {
    const control = new AbortController();
    function* steps(): Generator<void, string> {
      yield;
      control.abort(); // an edit arrives while the last step runs
      return "an answer for a text that has changed";
    }
    expect(await drive(steps(), { signal: control.signal })).toBeUndefined();
  });

  it("indexAt is -1 for a text with no block", () => {
    const { outline } = scanString("", md);
    expect(outline.blocks).toHaveLength(0);
    expect(outline.indexAt(0)).toBe(-1);
    const one = scanString("Text.\n", md).outline;
    expect(one.indexAt(0)).toBe(0);
  });
});
