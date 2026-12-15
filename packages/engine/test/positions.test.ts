import { describe, expect, it } from "vitest";
import { utf16Range } from "../src/spell/positions.ts";

// PanGloss's `at` counts code points in the word as sent; an editor counts UTF-16 units (serve-protocol.md,
// "Wrong-script letters"). The same index lands on different places once a word holds an astral letter.
describe("utf16Range maps a code point index to a UTF-16 range", () => {
  it("is the identity for a word of BMP letters", () => {
    expect(utf16Range("kitаbu", 3, "а")).toEqual({ start: 3, end: 4 });
  });

  it("counts a surrogate pair as one code point before the letter", () => {
    // U+1D41A (mathematical bold small a) is 2 UTF-16 units; the Cyrillic а after it is code point 2, unit 3.
    const word = "k\u{1d41a}аbu";
    expect(utf16Range(word, 2, "а")).toEqual({ start: 3, end: 4 });
    expect(word.slice(3, 4)).toBe("а");
  });

  it("gives a surrogate-pair letter a two-unit range", () => {
    const word = "ab\u{1d41a}c";
    expect(utf16Range(word, 2, "\u{1d41a}")).toEqual({ start: 2, end: 4 });
    expect(utf16Range(word, 3, "c")).toEqual({ start: 4, end: 5 });
  });

  it("counts the combining marks of an NFD word as code points", () => {
    // e + U+0301 + Cyrillic а: PanGloss's index of the а is 2, the editor's 2 as well, but after an astral letter they differ.
    const word = "\u{1d41a}éа";
    expect(utf16Range(word, 3, "а")).toEqual({ start: 4, end: 5 });
  });

  it("does not include the mark that follows a letter", () => {
    // Cyrillic ё written as е + U+0308: PanGloss names the base letter at 1; the mark is code point 2.
    const word = "kё";
    expect(utf16Range(word, 1, "е")).toEqual({ start: 1, end: 2 });
  });

  it("is undefined when the text there is not the letter, or the index is outside the word", () => {
    expect(utf16Range("kitabu", 3, "а")).toBeUndefined();
    expect(utf16Range("kitabu", 6, "u")).toBeUndefined();
    expect(utf16Range("kitabu", -1, "k")).toBeUndefined();
    expect(utf16Range("kitabu", 1.5, "i")).toBeUndefined();
    expect(utf16Range("kitabu", 0, "")).toBeUndefined();
  });
});
