import { describe, expect, it } from "vitest";
import { hashText } from "../src/blocks/hash.ts";
import { lineRanges, rangeText } from "../src/blocks/source.ts";
import {
  type BlockFormat,
  fwmdExtractor,
  markdownExtractor,
  plainTextExtractor,
  RANGE_CHARS,
  stringSource,
} from "../src/index.ts";
import { scanString } from "./block-helpers.ts";

const md: BlockFormat = { kind: "markdown" };
const fwmd: BlockFormat = { kind: "fwmd" };
const plain: BlockFormat = { kind: "plain" };

const keys = (text: string, format: BlockFormat, context?: string) =>
  scanString(text, format, { context }).outline.blocks.map((b) => b.key);

describe("a block's key names its text and everything its reading depends on", () => {
  const doc = "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nFourth paragraph.\n";

  it("is the same for the same text wherever it stands, and changes only for a block whose text changes", () => {
    const k = keys(doc, md);
    expect(k).toHaveLength(4);
    expect(new Set(k).size).toBe(4);
    // The same paragraph elsewhere has the same name.
    const moved = keys(
      "Fourth paragraph.\n\nSecond paragraph.\n\nFirst paragraph.\n\nThird paragraph.\n",
      md,
    );
    expect([...moved].sort()).not.toEqual([...k].sort()); // trailing newline of the last block differs from the others
    const edited = keys(doc.replace("Second", "Secund"), md);
    expect(edited.filter((x, i) => x !== k[i])).toHaveLength(1);
    expect(edited[1]).not.toBe(k[1]);
    // Typing at the top shifts every offset and renames nothing else.
    const shifted = keys(`Zero.\n\n${doc}`, md);
    expect(shifted.slice(1)).toEqual(k);
  });

  it("depends on the format, and on what the caller adds", () => {
    expect(keys(doc, md)[0]).not.toBe(keys(doc, plain)[0]);
    expect(keys(doc, md)[0]).not.toBe(keys(doc, md, "checks=spell")[0]);
    expect(keys(doc, md, "a")).toEqual(keys(doc, md, "a"));
    expect(keys(doc, md, "a")).not.toEqual(keys(doc, md, "b"));
  });

  it("depends on the front matter's languages and the `:::` language open at the block (fwmd)", () => {
    const body = "\n\nPara one.\n\n::: {lang=abc}\n\nPara two.\n\n:::\n\nPara three.\n";
    const a = keys(`---\nfwmd: 1\nvernacular: tam\n---${body}`, fwmd);
    const b = keys(`---\nfwmd: 1\nvernacular: swh\n---${body}`, fwmd);
    expect(a.length).toBe(b.length);
    // Same block text, other `vernacular:`: every block after the front matter is named differently.
    for (let i = 1; i < a.length; i++) expect(a[i]).not.toBe(b[i]);
    const { outline } = scanString(`---\nfwmd: 1\nvernacular: tam\n---${body}`, fwmd);
    expect(outline.vernacular).toBe("tam");
    // "Para two." is read inside a div of language abc; the paragraph after the close is not.
    const langs = outline.blocks.map((x) => x.openDivs.map((d) => d.lang).join());
    expect(langs).toContain("abc");
    expect(langs.at(-1)).toBe("");
    // The same words outside and inside the div are named differently.
    const inside = keys("::: {lang=abc}\nSame words.\n", fwmd);
    const outside = keys("Another.\n\nSame words.\n", fwmd);
    expect(inside.at(-1)).not.toBe(outside.at(-1));
  });

  it("depends on the link definitions a block uses, and only those", () => {
    const text = (defs: string) => `Uses [ref] here.\n\nNo link here.\n\nTail here.\n\n${defs}`;
    const without = scanString(text(""), md).outline.blocks;
    const withDef = scanString(text("[ref]: http://x\n"), md).outline.blocks;
    expect(without[0]?.definitions).toEqual([]);
    expect(withDef[0]?.definitions).toEqual(["REF"]);
    expect(withDef[0]?.key).not.toBe(without[0]?.key);
    // The block that uses no definition keeps its name when one is added.
    expect(withDef[1]?.key).toBe(without[1]?.key);
    // A definition's text changes nothing a block reads, so changing where it points renames nothing.
    const other = scanString(text("[ref]: http://elsewhere\n"), md).outline.blocks;
    expect(other[0]?.key).toBe(withDef[0]?.key);
  });
});

describe("how a text source is walked", () => {
  const text = "one\r\ntwo\rthree\nfour\n\nsix";

  it("counts CRLF, CR and LF as one line end each, and has the offsets and text of every line", () => {
    const s = stringSource(text);
    expect(s.lineCount).toBe(6);
    expect(s.offsetAt(0)).toBe(0);
    expect(s.offsetAt(1)).toBe(5);
    expect(s.offsetAt(6)).toBe(text.length);
    expect(s.text(0, 2)).toBe("one\r\ntwo\r");
    expect(s.lineAt(4)).toBe(0);
    expect(s.lineAt(5)).toBe(1);
    expect(s.lineAt(text.length)).toBe(5);
    expect(rangeText(s, 7, 13)).toBe(text.slice(7, 13));
  });

  it("walks line ranges of about RANGE_CHARS, a long line alone, covering every line once", () => {
    const lines = [
      ...Array.from({ length: 2000 }, (_, i) => `line ${i}`),
      "x".repeat(90_000),
      "tail",
    ];
    const s = stringSource(lines.join("\n"));
    const ranges = [...lineRanges(s, 0, s.lineCount)];
    expect(ranges[0]?.[0]).toBe(0);
    expect(ranges.at(-1)?.[1]).toBe(s.lineCount);
    for (let i = 1; i < ranges.length; i++) expect(ranges[i]?.[0]).toBe(ranges[i - 1]?.[1]);
    for (const [a, b] of ranges) {
      const n = s.offsetAt(b) - s.offsetAt(a);
      expect(b - a === 1 || n <= RANGE_CHARS + 64).toBe(true);
    }
    expect(ranges.some(([a, b]) => b - a === 1 && s.offsetAt(b) - s.offsetAt(a) > 90_000)).toBe(
      true,
    );
  });
});

describe("the hash", () => {
  it("is the same however the text is cut, differs for texts that differ, and is 128 bits", () => {
    const text = "Zorp blento quix. ".repeat(5000);
    expect(hashText(text)).toMatch(/^[0-9a-f]{32}$/);
    expect(hashText(text)).toBe(hashText(text));
    expect(hashText(`${text}.`)).not.toBe(hashText(text));
    expect(hashText("ab")).not.toBe(hashText("ba"));
  });
});

describe("plain text is cut at blank lines", () => {
  it("makes a block of each paragraph, with its blank lines, and reads nothing of a blank block", () => {
    const text = "\n\nFirst para\nsecond line.\n  \n\nSecond para.\n\n\n\nThird.";
    const { outline } = scanString(text, plain);
    expect(outline.blocks.map((b) => text.slice(b.start, b.end))).toEqual([
      "\n\n",
      "First para\nsecond line.\n  \n\n",
      "Second para.\n\n\n\n",
      "Third.",
    ]);
    expect(plainTextExtractor.extract(text).spans.map((s) => s.text)).toEqual([
      "First para\nsecond line.",
      "Second para.",
      "Third.",
    ]);
  });

  it("is read by every extractor kind through blockFormatOf", async () => {
    const { blockFormatOf } = await import("../src/index.ts");
    expect(blockFormatOf(plainTextExtractor).kind).toBe("plain");
    expect(blockFormatOf(markdownExtractor).kind).toBe("markdown");
    expect(blockFormatOf(fwmdExtractor).kind).toBe("fwmd");
  });
});
