import { GDR_TABLE_STYLES, parse, readGuide } from "@vern/fwmd";
import { describe, expect, test } from "vitest";
import {
  blockAtLine,
  blockStartLines,
  lineOfBlock,
  lineOfOffset,
  readStartLines,
} from "./guide-sync.ts";

const text = [
  "---",
  "fwmd: 1",
  "analysis: en",
  "vernacular: qaa",
  "writingSystems:",
  "  en:",
  "    lang: en",
  '    dir: "ltr"',
  '    font: "Charis SIL"',
  "---",
  "",
  "# Part",
  "",
  "Hello *there*.",
  "",
  "::: {.interlinear}",
  "word: a b",
  ":::",
  "",
  "```motif-query",
  "id: x",
  "```",
  "",
  "- one",
  "- two",
  "",
].join("\n");

describe("line mapping", () => {
  test("offsets map to zero-based lines", () => {
    expect(lineOfOffset("a\nb\nc", 0)).toBe(0);
    expect(lineOfOffset("a\nb\nc", 2)).toBe(1);
    expect(lineOfOffset("a\nb\nc", 99)).toBe(2);
  });

  test("each parsed block starts on its source line", () => {
    const doc = parse(text, { tableStyles: GDR_TABLE_STYLES });
    const starts = blockStartLines(text, doc.blocks);
    expect(doc.blocks.map((b) => b.kind)).toEqual([
      "heading",
      "paragraph",
      "interlinear",
      "fence",
      "list",
    ]);
    expect(starts).toEqual([11, 13, 15, 19, 23]);
  });

  test("a block with no range starts with the block before it", () => {
    const starts = blockStartLines("a\nb\nc", [
      { kind: "paragraph", runs: [], range: { start: 2, end: 3 } },
      { kind: "paragraph", runs: [] },
      { kind: "paragraph", runs: [], range: { start: 4, end: 5 } },
    ]);
    expect(starts).toEqual([1, 1, 2]);
  });

  test("a line belongs to the last block that starts at or above it", () => {
    const starts = [11, 13, 15, 19, 23];
    expect(blockAtLine(starts, 0)).toBe(0);
    expect(blockAtLine(starts, 11)).toBe(0);
    expect(blockAtLine(starts, 12)).toBe(0);
    expect(blockAtLine(starts, 13)).toBe(1);
    expect(blockAtLine(starts, 18)).toBe(2);
    expect(blockAtLine(starts, 24)).toBe(4);
    expect(blockAtLine([], 5)).toBe(0);
  });

  test("a block index maps back to its line", () => {
    expect(lineOfBlock([11, 13], 1)).toBe(13);
    expect(lineOfBlock([11, 13], 2)).toBeUndefined();
  });
});

describe("readStartLines on a whole-Guide export", () => {
  const section = (n: number, discussion: string) =>
    [
      "---",
      "fwmd: 1",
      `record: "/lists/GDR/GDR-${n}"`,
      `guid: 00000000-0000-0000-0000-00000000000${n}`,
      'parent: ""',
      `position: ${n}`,
      "---",
      "",
      "::: {field=title}",
      `Section ${n}`,
      ":::",
      "",
      "::: {field=description}",
      "",
      ":::",
      "",
      "::: {field=discussion}",
      discussion,
      ":::",
      "",
    ].join("\n");
  const export_ = `${section(1, "First paragraph.\n\nSecond paragraph.")}\n${section(2, "Third.")}`;

  test("starts every block on the line of the export it was read from, in order", () => {
    const lines = export_.split("\n");
    const read = readGuide(export_, { tableStyles: GDR_TABLE_STYLES });
    const starts = readStartLines(read);
    expect(starts).toHaveLength(read.document.blocks.length);
    expect(starts.map((l) => lines[l])).toEqual([
      "Section 1",
      "First paragraph.",
      "Second paragraph.",
      "Section 2",
      "Third.",
    ]);
    expect(starts.every((l, i) => i === 0 || l >= (starts[i - 1] ?? 0))).toBe(true);
  });

  test("is the same as blockStartLines for an ordinary document", () => {
    const read = readGuide(text, { tableStyles: GDR_TABLE_STYLES });
    expect(readStartLines(read)).toEqual(blockStartLines(text, read.document.blocks));
  });
});
