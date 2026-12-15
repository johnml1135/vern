import { describe, expect, it } from "vitest";
import { markRange, snapToGraphemes } from "./graphemes.ts";

describe("snapToGraphemes", () => {
  it("widens a hit that starts inside a Tamil cluster to the whole cluster", () => {
    // எ ன ் ப ா ன ் : clusters எ | ன் | பா | ன்; the hit ான் starts on the vowel sign of பா
    const word = "என்பான்";
    expect(snapToGraphemes(word, 4, 7)).toEqual([3, 7]);
    expect(word.slice(...snapToGraphemes(word, 4, 7))).toBe("பான்");
  });
  it("widens an end that falls inside a cluster", () => {
    const word = "என்பான்";
    expect(snapToGraphemes(word, 0, 2)).toEqual([0, 3]);
  });
  it("leaves a hit already on cluster boundaries alone", () => {
    const word = "என்பான்";
    expect(snapToGraphemes(word, 3, 7)).toEqual([3, 7]);
    expect(snapToGraphemes("walking", 4, 7)).toEqual([4, 7]);
  });
  it("keeps an empty or out-of-range hit inside the word", () => {
    expect(snapToGraphemes("abc", 1, 1)).toEqual([1, 1]);
    expect(snapToGraphemes("abc", 2, 9)).toEqual([2, 3]);
  });
});

describe("markRange", () => {
  it("returns the whole cluster for a needle that splits one", () => {
    expect(markRange("என்பான்", "ான்")).toEqual([3, 7]);
  });
  it("is case-insensitive and undefined when the needle is absent or empty", () => {
    expect(markRange("Walking", "walk")).toEqual([0, 4]);
    expect(markRange("walk", "xyz")).toBeUndefined();
    expect(markRange("walk", "")).toBeUndefined();
  });
});
