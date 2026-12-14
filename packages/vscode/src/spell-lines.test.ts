import { describe, expect, it } from "vitest";
import { lineDoc } from "./spell-line-doc.fixture.ts";
import { alignToLines, hasMarkup, touchesMarkup } from "./spell-lines.ts";

describe("alignToLines", () => {
  it("widens to whole lines and takes the line break, so neighbours join", () => {
    const d = lineDoc("one\ntwo\nthree\n");
    expect(alignToLines(d, [5, 6])).toEqual([4, 8]);
    expect(alignToLines(d, [0, 1])).toEqual([0, 4]);
  });

  it("counts a CRLF break as two offsets", () => {
    const d = lineDoc("one\r\ntwo\r\nthree");
    expect(alignToLines(d, [6, 7])).toEqual([5, 10]);
    // The last line has no break to take.
    expect(alignToLines(d, [11, 12])).toEqual([10, 15]);
  });

  it("is the whole text for a one-line document and empty for no text", () => {
    expect(alignToLines(lineDoc("abc"), [1, 2])).toEqual([0, 3]);
    expect(alignToLines(lineDoc(""), [0, 0])).toEqual([0, 0]);
  });
});

describe("touchesMarkup", () => {
  const edit = (d: string, start: number, newLength: number) =>
    touchesMarkup(lineDoc(d), { start, oldLength: 0, newLength });

  it("is true for an edit on a line with language markup", () => {
    expect(edit("a [b]{lang=ar} c\nplain\n", 2, 1)).toBe(true);
    expect(edit("a [b]{lang=ar} c\nplain\n", 16, 1)).toBe(false);
  });

  it("is true for an edit inside the front matter, false after it", () => {
    const d = "---\nlanguages: [sw]\n---\nplain text\n";
    expect(edit(d, 6, 1)).toBe(true);
    expect(edit(d, 26, 1)).toBe(false);
  });
});

describe("hasMarkup", () => {
  it("sees brackets, lang=, .v, .a, div fences and front matter, and not plain text", () => {
    expect(hasMarkup("a [b]{lang=ar}")).toBe(true);
    expect(hasMarkup("---\nlang: x\n---\ntext")).toBe(true);
    expect(hasMarkup("::: x\n")).toBe(true);
    expect(hasMarkup("a [b]{.a}")).toBe(true);
    expect(hasMarkup("plain words only\nand more\n")).toBe(false);
  });
});
