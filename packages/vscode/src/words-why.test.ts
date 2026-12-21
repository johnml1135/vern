import type { WordVerdict } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { bucketNote, policyKeyOf, ruleName, whyLines } from "./words-why.ts";

const v = (bucket: WordVerdict["bucket"], over: Partial<WordVerdict> = {}): WordVerdict => ({
  class: "undecided",
  bucket,
  ...over,
});

describe("whyLines (#525)", () => {
  it("names the policy rule as the Text Policy picker does, and the text it matched", () => {
    const lines = whyLines(
      v("non-word", {
        ruleId: "policy.urls",
        evidence: { matched: { matched: "https://x.org", charIndex: 0, offset: 0 } },
      }),
    );
    expect(lines).toEqual([
      "PanGloss says: not a word (a policy rule)",
      "Rule: Web addresses",
      "Matched \u201chttps://x.org\u201d at letter 1",
    ]);
  });

  it("says the out-of-inventory letters and where the word could not be cut, counting letters from 1", () => {
    const lines = whyLines(
      v("out-of-inventory", {
        ruleId: "script.out-of-inventory",
        evidence: {
          outOfInventoryLetters: [{ at: 2, letter: "x", script: "Latn" }],
          unsegmentableAt: { charIndex: 2, offset: 2 },
        },
      }),
    );
    expect(lines).toContain("Letters the grammar does not have: \u201cx\u201d (letter 3)");
    expect(lines).toContain("Could not be cut into parts from letter 3");
    // A script.* id says nothing the bucket does not.
    expect(lines.some((l) => l.startsWith("Rule:"))).toBe(false);
  });

  it("words an encoding defect with its code point, and a wrong-script swap with the fixed word", () => {
    expect(
      whyLines(
        v("encoding-defect", {
          evidence: {
            encodingDefects: [{ at: 1, char: "\uFB01", kind: "compatibility-ligature" }],
          },
        }),
      ),
    ).toContain("letter 2 is a ligature character from an old encoding: U+FB01");
    const fix = whyLines(
      v("wrong-script", {
        evidence: {
          fix: {
            word: "tay",
            changes: [{ at: 1, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
          },
        },
      }),
    );
    expect(fix).toContain("letter 2 \u201c\u0430\u201d (Cyrl) looks like \u201ca\u201d (Latn)");
    expect(fix).toContain("With those swapped the word is \u201ctay\u201d");
  });

  it("says near misses and the language of an other-language word, and survives odd evidence", () => {
    expect(
      whyLines(v("likely-typo", { evidence: { nearMisses: [{ word: "kati", distance: 1 }] } })),
    ).toContain("Close to: kati (1 edit)");
    expect(whyLines(v("other-language", { language: "en" }))).toContain("Accepted as en");
    expect(() =>
      whyLines(v("non-word", { evidence: { matched: 5, fix: "x", limits: 3 } })),
    ).not.toThrow();
  });
});

describe("policy rule ids", () => {
  it("maps each PanGloss policy id to a Text Policy switch and no other id", () => {
    expect(policyKeyOf("policy.paths-and-dates")).toBe("pathsAndDates");
    expect(policyKeyOf("policy.all-caps")).toBe("allCaps");
    expect(policyKeyOf("script.wrong-script")).toBeUndefined();
    expect(policyKeyOf(undefined)).toBeUndefined();
    expect(ruleName("policy.snake-case")).toBe("snake_case words");
  });

  it("leaves the plain answers of a group without a note", () => {
    expect(bucketNote(v("unknown"))).toBeUndefined();
    expect(bucketNote(v("accepted"))).toBeUndefined();
    expect(bucketNote(v("encoding-defect"))).toBe("damaged text");
  });
});
