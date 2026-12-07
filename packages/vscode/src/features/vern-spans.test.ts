import { describe, expect, it } from "vitest";
import { inVernSpan, selectedWords } from "./vern-spans.ts";

describe("inVernSpan", () => {
  const line = 'The prefix [mang-]{.v} and [word]{ws=ar} then [mamalit]{.v custom-style="X"}.';
  it("is true inside a .v span, including its edges", () => {
    expect(inVernSpan(line, line.indexOf("mang") + 1)).toBe(true);
    expect(inVernSpan(line, line.indexOf("mang"))).toBe(true);
    expect(inVernSpan(line, line.indexOf("mamalit") + 3)).toBe(true);
  });
  it("is false in analysis text and in other writing systems", () => {
    expect(inVernSpan(line, 2)).toBe(false);
    expect(inVernSpan(line, line.indexOf("word") + 1)).toBe(false);
  });
});

describe("selectedWords", () => {
  const text = "A plain [mamalit]{.v} and [word]{ws=ar}";
  const all = [{ text, from: 0, to: text.length }];
  it("takes every word of a plaintext selection", () => {
    expect(selectedWords(all, false)).toEqual([
      "A",
      "plain",
      "mamalit",
      "v",
      "and",
      "word",
      "ws",
      "ar",
    ]);
  });
  it("keeps only words inside .v spans in a .fw.md selection", () => {
    expect(selectedWords(all, true)).toEqual(["mamalit"]);
  });
  it("respects the selected columns", () => {
    expect(selectedWords([{ text: "aa bb cc", from: 3, to: 5 }], false)).toEqual(["bb"]);
  });
});

describe("whole-document words in a .fw.md file", () => {
  it("keeps only words inside .v spans", () => {
    const text = "plain words [membaca buku]{.v} and [read]{.en} then [baca]{.v lang=id}";
    expect(selectedWords([{ text, from: 0, to: text.length }], true)).toEqual([
      "membaca",
      "buku",
      "baca",
    ]);
  });
});
