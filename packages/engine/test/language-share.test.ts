import { describe, expect, it } from "vitest";
import { acceptedCounts, assumedPrimary, primaryLanguage } from "../src/index.ts";

const c = (...e: [string, number][]) => new Map(e);

describe("primaryLanguage", () => {
  it("is primary at exactly 90%", () => {
    expect(primaryLanguage(c(["a", 90], ["b", 10]))).toEqual({ kind: "primary", language: "a" });
  });
  it("is multilingual at 89.9%", () => {
    const r = primaryLanguage(c(["a", 899], ["b", 101]));
    expect(r.kind).toBe("multilingual");
    if (r.kind === "multilingual") {
      expect(r.shares.map((s) => s.language)).toEqual(["a", "b"]);
      expect(r.shares[0]?.percent).toBeCloseTo(89.9);
      expect(r.shares[1]?.percent).toBeCloseTo(10.1);
    }
  });
  it("is primary just over 90%", () => {
    expect(primaryLanguage(c(["a", 901], ["b", 99]))).toEqual({ kind: "primary", language: "a" });
  });
  it("is primary at 100%", () => {
    expect(primaryLanguage(c(["a", 7]))).toEqual({ kind: "primary", language: "a" });
  });
  it("is multilingual with no shares for zero words", () => {
    expect(primaryLanguage(c())).toEqual({ kind: "multilingual", shares: [] });
    expect(primaryLanguage(c(["a", 0]))).toEqual({ kind: "multilingual", shares: [] });
  });
  it("keeps the given order on a 50/50 tie", () => {
    expect(primaryLanguage(c(["b", 5], ["a", 5]))).toEqual({
      kind: "multilingual",
      shares: [
        { language: "b", percent: 50 },
        { language: "a", percent: 50 },
      ],
    });
  });
  it("honours a custom threshold", () => {
    expect(primaryLanguage(c(["a", 6], ["b", 4]), 0.6).kind).toBe("primary");
  });
});

describe("assumedPrimary", () => {
  it("marks a sentence with no accepted word (assumed) first language", () => {
    const s = { words: [{ language: "swh", accepted: false }] };
    expect(assumedPrimary(s, ["swh", "en"])).toEqual({
      assumed: true,
      language: "swh",
      label: "(assumed) swh",
    });
  });
  it("marks an empty sentence the same way", () => {
    expect(assumedPrimary({ words: [] }, ["en"])).toMatchObject({
      assumed: true,
      label: "(assumed) en",
    });
  });
  it("takes the language with most accepted words", () => {
    const s = {
      words: [
        { language: "swh", accepted: true },
        { language: "en", accepted: true },
        { language: "en", accepted: true },
        { language: "swh", accepted: false },
      ],
    };
    expect(assumedPrimary(s, ["swh", "en"])).toEqual({ assumed: false, language: "en" });
  });
  it("breaks a tie by the ordered set", () => {
    const s = {
      words: [
        { language: "en", accepted: true },
        { language: "swh", accepted: true },
      ],
    };
    expect(assumedPrimary(s, ["swh", "en"])).toEqual({ assumed: false, language: "swh" });
  });
});

describe("acceptedCounts", () => {
  it("counts only accepted words", () => {
    const counts = acceptedCounts([
      {
        words: [
          { language: "a", accepted: true },
          { language: "a", accepted: false },
        ],
      },
      { words: [{ language: "b", accepted: true }] },
    ]);
    expect([...counts]).toEqual([
      ["a", 1],
      ["b", 1],
    ]);
  });
});
