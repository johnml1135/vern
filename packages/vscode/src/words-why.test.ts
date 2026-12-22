import type { WordVerdict } from "@vern/engine";
import { describe, expect, it } from "vitest";
import {
  bucketNote,
  bucketText,
  policyKeyOf,
  rowFlags,
  ruleName,
  scriptName,
  whyLines,
} from "./words-why.ts";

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
      "Reason: not a word (a policy rule)",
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
    expect(fix).toContain(
      "Look-alike letters: \u201c\u0430\u201d (letter 2, Cyrillic) for \u201ca\u201d (Latin)",
    );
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

describe("incomplete, scripts and future buckets (#525)", () => {
  it("says an invalid_shape word cannot be made from the grammar's letters, not that it stopped early", () => {
    const w = v("incomplete", {
      evidence: { limits: ["invalid_shape"], unsegmentableAt: { charIndex: 1, offset: 1 } },
    });
    expect(bucketText(w)).toBe("letters that do not fit the grammar");
    expect(bucketNote(w)).toBe("letters that do not fit the grammar");
    const lines = whyLines(w);
    expect(lines).toContain("The grammar's letters cannot make up this word");
    expect(lines).toContain("Could not be cut into parts from letter 2");
    expect(lines.some((l) => l.startsWith("Stopped early"))).toBe(false);
  });

  it("says characters of a word with no letter in it (#577)", () => {
    const w = v("incomplete", {
      evidence: {
        limits: ["invalid_shape"],
        unsegmentableAt: { charIndex: 1, offset: 1 },
        outOfInventoryLetters: [{ letter: "9", at: 0 }],
      },
    });
    expect(bucketNote(w, "987")).toBe("characters that do not fit the grammar");
    expect(whyLines(w, "987")).toEqual([
      "Reason: characters that do not fit the grammar",
      "Characters the grammar does not have: \u201c9\u201d (character 1)",
      "Could not be cut into parts from character 2",
      "The grammar's characters cannot make up this word",
    ]);
  });

  it("still says a work or time limit stopped the check, and keeps that bucket text", () => {
    const w = v("incomplete", { evidence: { limits: ["timed_out"] } });
    expect(bucketText(w)).toBe("not fully checked");
    expect(whyLines(w)).toContain("Stopped early: the time limit was reached");
  });

  it("groups foreign letters into one line per script, named in English", () => {
    const lines = whyLines(
      v("other-script", {
        evidence: {
          foreignLetters: [
            { at: 0, letter: "h", script: "Latn" },
            { at: 1, letter: "t", script: "Latn" },
            { at: 2, letter: "p", script: "Latn" },
            { at: 3, letter: "t", script: "Latn" },
          ],
        },
      }),
    );
    expect(lines).toEqual(["Reason: another script", "Letters h, t, p are in the Latin script"]);
    expect(scriptName("Latn")).toBe("Latin");
    expect(
      whyLines(
        v("other-script", {
          evidence: { foreignLetters: [{ at: 0, letter: "a", script: "Latn" }] },
        }),
      ),
    ).toContain("Letter a is in the Latin script");
  });

  it("shows a bucket this Vern does not know as unknown, with its name", () => {
    const w: WordVerdict = { class: "unknown", bucket: "unknown", futureBucket: "brand-new" };
    expect(whyLines(w)[0]).toBe('Reason: unknown (PanGloss\'s "brand-new")');
    expect(bucketNote(w)).toContain("brand-new");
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

describe("rowFlags (#525)", () => {
  it("gives the decisions to unknown and undecided words of a project, and Edit Policy Rule to a policy row", () => {
    expect(rowFlags("swh", "unknown", v("unknown"))).toBe("vern.word vern.unknownWord");
    expect(rowFlags(undefined, "unknown", v("unknown"))).toBe("vern.word");
    expect(rowFlags("swh", "accepted", v("accepted"))).toBe("vern.word");
    expect(rowFlags("swh", "undecided", v("non-word", { ruleId: "policy.urls" }))).toBe(
      "vern.word vern.unknownWord vern.policyRule",
    );
    expect(rowFlags("swh", "undecided", v("wrong-script", { ruleId: "script.wrong-script" }))).toBe(
      "vern.word vern.unknownWord",
    );
  });
});
