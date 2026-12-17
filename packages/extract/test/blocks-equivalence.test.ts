import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  blockFormatOf,
  fwmdExtractor,
  markdownExtractor,
  plainTextExtractor,
  usfmExtractor,
} from "../src/index.ts";
import {
  exact,
  firstDifference,
  genDoc,
  mulberry32,
  perChar,
  readByBlocks,
  scanString,
} from "./block-helpers.ts";

const BOM = "\uFEFF";
/** The whole-file readers are slow on large texts; these tests read each text twice. */
const SLOW = 120_000;

/** Whole-file reading and reading by blocks must give the same spans, offsets, languages and diagnostics. */
function expectSame(text: string, ex: typeof markdownExtractor, label: string): void {
  const whole = exact(ex.extract(text));
  const blocks = exact(readByBlocks(text, blockFormatOf(ex)));
  const d = firstDifference(whole, blocks);
  if (d !== "") throw new Error(`${label}: ${ex.id} reads differently by blocks at ${d}`);
}

describe("reading by blocks equals reading the whole file", () => {
  const kinds = [
    ["markdown", markdownExtractor, false],
    ["fwmd", fwmdExtractor, true],
    ["plain", plainTextExtractor, false],
  ] as const;

  it.each(kinds)(
    "%s: 100 seeded random documents of a few KB",
    (_n, ex, fwmd) => {
      for (let seed = 1; seed <= 100; seed++)
        expectSame(genDoc(mulberry32(seed), { fwmd, chars: 2500 }), ex, `seed ${seed}`);
    },
    SLOW,
  );

  it.each(kinds)(
    "%s: 6 seeded random documents of several chunks (60 KB)",
    (_n, ex, fwmd) => {
      // Larger than a chunk (16 KB), so the scan holds blocks back and scans them again with the next chunk.
      for (let seed = 5000; seed < 5006; seed++)
        expectSame(genDoc(mulberry32(seed), { fwmd, chars: 60_000 }), ex, `seed ${seed}`);
    },
    SLOW,
  );

  /** Markdown files of this repository: real text with fences, tables, lists, links and definitions. */
  function repoMarkdown(): { path: string; text: string }[] {
    const root = join(import.meta.dirname, "..", "..", "..");
    const found: { path: string; text: string }[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name.startsWith(".")) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith(".md"))
          found.push({ path: relative(root, p), text: readFileSync(p, "utf8") });
      }
    };
    walk(join(root, "docs"));
    walk(join(root, "packages", "extract"));
    return found;
  }

  it(
    "reads every Markdown file of docs/ as the whole file does, as Markdown and as fwmd",
    () => {
      const files = repoMarkdown();
      expect(files.length).toBeGreaterThan(20);
      for (const f of files) {
        expectSame(f.text, markdownExtractor, f.path);
        expectSame(f.text, fwmdExtractor, f.path);
      }
    },
    SLOW,
  );

  it("keeps the byte order mark, CRLF line ends, front matter, ::: languages and definitions right", () => {
    const body = [
      "---",
      "fwmd: 1",
      "vernacular: tam",
      "analysis: en",
      "---",
      "",
      "Zorp [blento]{.v} quix [ref].",
      "",
      "::: {lang=abc}",
      "Glarn in the div [tako][ref].",
      "",
      "::: {lang=xyz}",
      "Nested mivu.",
      ":::",
      "",
      "Back in abc.",
      ":::",
      "",
      "Outside again.",
      "",
      "```{.gloss}",
      "\\tx-qq sene roka",
      "\\gl gloss",
      "```",
      "",
      "[ref]: http://example.com",
      "",
    ];
    for (const eol of ["\n", "\r\n"])
      for (const bom of ["", BOM]) {
        const text = bom + body.join(eol);
        expectSame(text, fwmdExtractor, `fwmd eol ${JSON.stringify(eol)} bom ${bom !== ""}`);
        expectSame(
          text,
          markdownExtractor,
          `markdown eol ${JSON.stringify(eol)} bom ${bom !== ""}`,
        );
        expectSame(text, plainTextExtractor, `plain eol ${JSON.stringify(eol)} bom ${bom !== ""}`);
      }
  });

  it("puts a definition before the block that uses it, and no span points into it", () => {
    const text =
      "First [ref] and [other][REF].\n\nA fence follows:\n\n```\n[ref]: nothing\n```\n\n[ref]: http://x\n";
    const { outline } = scanString(text, blockFormatOf(markdownExtractor));
    const used = outline.blocks.filter((b) => b.definitions.length > 0);
    expect(used.length).toBeGreaterThan(0);
    expect(used.every((b) => b.definitions.join() === "REF")).toBe(true);
    const r = readByBlocks(text, blockFormatOf(markdownExtractor));
    for (const s of r.spans) {
      expect(s.raw[0]).toBeGreaterThanOrEqual(0);
      expect(s.raw[1]).toBeLessThanOrEqual(text.length);
      expect(text.slice(...s.raw).replace(/\s+/g, " ")).toContain(s.text.split(" ")[0] as string);
    }
    expectSame(text, markdownExtractor, "definition");
  });

  it("USFM and other whole-file formats are one block that reads as it always did", () => {
    const text = "\\id GEN\n\\c 1\n\\p\n\\v 1 Zorp blento quix.\n";
    const { outline } = scanString(text, blockFormatOf(usfmExtractor));
    expect(outline.blocks).toHaveLength(1);
    expect(exact(readByBlocks(text, blockFormatOf(usfmExtractor)))).toEqual(
      exact(usfmExtractor.extract(text)),
    );
  });
});

describe("a block over 16 KB is read in pieces", () => {
  const word = (i: number) => `w${(i * 7919) % 1000}x`;

  it("plain: a 400 KB paragraph is cut at spaces; the words and their offsets are the whole file's", () => {
    const text = Array.from({ length: 6000 }, (_, i) =>
      Array.from({ length: 10 }, (_, k) => word(i * 10 + k)).join(" "),
    ).join("\n");
    const { outline } = scanString(text, { kind: "plain" });
    expect(outline.blocks.length).toBeGreaterThan(10);
    // A piece is a few KB, never the whole paragraph.
    expect(Math.max(...outline.blocks.map((b) => b.end - b.start))).toBeLessThan(40_000);
    const whole = plainTextExtractor.extract(text);
    const blocks = readByBlocks(text, { kind: "plain" });
    expect(blocks.spans.length).toBeGreaterThan(whole.spans.length);
    expect(perChar(blocks)).toEqual(perChar(whole));
  });

  it(
    "markdown: a 56,000-line paragraph, a list and a quote read the same letters at the same offsets",
    () => {
      for (const make of [
        (i: number) =>
          `${word(i)} ${word(i + 1)} *${word(i + 2)}* and [${word(i + 3)}](u) ${word(i + 4)}`,
        (i: number) => `- ${word(i)} ${word(i + 1)} *${word(i + 2)}*`,
        (i: number) => `> ${word(i)} ${word(i + 1)} *${word(i + 2)}*`,
      ]) {
        const text = `${Array.from({ length: 6000 }, (_, i) => make(i)).join("\n")}\n\nAfter.\n`;
        const { outline } = scanString(text, { kind: "markdown" });
        expect(outline.blocks.length).toBeGreaterThan(5);
        expect(perChar(readByBlocks(text, { kind: "markdown" }))).toEqual(
          perChar(markdownExtractor.extract(text)),
        );
      }
    },
    SLOW,
  );

  it("markdown: a table over 16 KB has the same words but not the same `|` (the pieces have no header row)", () => {
    const rows = Array.from({ length: 1500 }, (_, i) => `| ${word(i)} | ${word(i + 1)} |`);
    const text = `| head one | head two |\n| --- | --- |\n${rows.join("\n")}\n`;
    const { outline } = scanString(text, { kind: "markdown" });
    expect(outline.blocks.length).toBeGreaterThan(1);
    const wordsOf = (e: ReturnType<typeof readByBlocks>) =>
      e.spans.flatMap((s) => s.text.split(/[\s|]+/)).filter((w) => /\w/.test(w));
    const whole = markdownExtractor.extract(text);
    const blocks = readByBlocks(text, { kind: "markdown" });
    expect(wordsOf(blocks)).toEqual(wordsOf(whole));
    const bars = (e: ReturnType<typeof readByBlocks>) =>
      e.spans
        .map((s) => s.text)
        .join("\n")
        .split("|").length;
    // The documented difference: after a cut the rows are paragraphs, so their pipes are text. Nothing else differs.
    expect(bars(blocks)).not.toBe(bars(whole));
  });
});
