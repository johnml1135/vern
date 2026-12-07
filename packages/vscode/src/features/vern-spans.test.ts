import { describe, expect, it } from "vitest";
import { inVernSpan, wordsOf } from "./vern-spans.ts";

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

describe("wordsOf", () => {
  it("splits on anything that is not a letter, mark or digit", () => {
    expect(wordsOf("mem-baca, naïve; x2")).toEqual(["mem", "baca", "naïve", "x2"]);
  });
});
