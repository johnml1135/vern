import { describe, expect, it } from "vitest";
import type { GuideOutline } from "./guide-outline.ts";
import { type LineChange, mapLensLines, mapLine, mapOutline } from "./guide-stale.ts";

const at = (line: number, character = 0) => ({ line, character });
const insertLines = (line: number, text: string): LineChange => ({
  start: at(line, 3),
  end: at(line, 3),
  text,
});

describe("mapLine", () => {
  it("moves lines after an inserted line down and leaves the ones before", () => {
    const c = [insertLines(5, "\nnew")];
    expect(mapLine(4, c)).toBe(4);
    expect(mapLine(5, c)).toBe(5);
    expect(mapLine(6, c)).toBe(7);
  });
  it("moves lines up after a deletion across lines", () => {
    const c: LineChange[] = [{ start: at(2), end: at(4), text: "" }];
    expect(mapLine(10, c)).toBe(8);
    expect(mapLine(3, c)).toBe(2);
  });
  it("moves a line down when a line is typed at its start", () => {
    expect(mapLine(7, [{ start: at(7), end: at(7), text: "x\n" }])).toBe(8);
  });
});

const outline: GuideOutline = {
  symbols: [
    {
      name: "A",
      detail: "",
      kind: "heading",
      line: 2,
      endLine: 9,
      endCharacter: 0,
      lineLength: 1,
      children: [
        {
          name: "B",
          detail: "",
          kind: "heading",
          line: 6,
          endLine: 9,
          endCharacter: 0,
          lineLength: 1,
          children: [],
        },
      ],
    },
  ],
  folds: [{ start: 2, end: 9 }],
};

describe("mapOutline and mapLensLines", () => {
  it("keeps the last outline and lenses on their lines through an edit above them", () => {
    const c = [insertLines(0, "\n\n")];
    const o = mapOutline(outline, c);
    expect(o.symbols[0]?.line).toBe(4);
    expect(o.symbols[0]?.children[0]?.line).toBe(8);
    expect(o.folds).toEqual([{ start: 4, end: 11 }]);
    expect(mapLensLines([{ line: 6, title: "t" }], c)).toEqual([{ line: 8, title: "t" }]);
  });
});
