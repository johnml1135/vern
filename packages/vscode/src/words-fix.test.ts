import type { WordVerdict } from "@vern/engine";
import { describe, expect, it } from "vitest";
import {
  isFieldWorksData,
  planFix,
  scriptChangesOf,
  scriptFixOf,
  stillTheWord,
} from "./words-fix.ts";
import { fixChangesText, rowFlags } from "./words-why.ts";

// The reply is the shape PanGloss v0.48.0 documents for `classify` (serve-protocol.md, op classify): a wrong-script
// word whose evidence carries `fix`.
const wrongScript = (evidence: Record<string, unknown> | undefined): WordVerdict => ({
  class: "undecided",
  bucket: "wrong-script",
  ruleId: "script.wrong-script",
  ...(evidence ? { evidence } : {}),
});
const RECORDED = wrongScript({
  fix: {
    word: "tay",
    changes: [{ at: 1, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
  },
});

describe("scriptFixOf (vern#538)", () => {
  it("is the word PanGloss gave as the fix", () => {
    expect(scriptFixOf(RECORDED)).toBe("tay");
  });
  it("offers nothing without a fix in the evidence", () => {
    expect(scriptFixOf(wrongScript(undefined))).toBeUndefined();
    expect(
      scriptFixOf(wrongScript({ foreignLetters: [{ at: 0, letter: "x", script: "Latn" }] })),
    ).toBeUndefined();
    expect(scriptFixOf({ class: "undecided", bucket: "other-script" })).toBeUndefined();
  });
  it("offers nothing for a fix that is malformed or says nothing to change", () => {
    expect(scriptFixOf(wrongScript({ fix: "tay" }))).toBeUndefined();
    expect(scriptFixOf(wrongScript({ fix: { changes: [{}] } }))).toBeUndefined();
    expect(scriptFixOf(wrongScript({ fix: { word: "", changes: [{}] } }))).toBeUndefined();
    expect(scriptFixOf(wrongScript({ fix: { word: "tay", changes: [] } }))).toBeUndefined();
  });
  it("puts the action on the row only with a fix", () => {
    expect(rowFlags("tam", "undecided", RECORDED)).toBe(
      "vern.word vern.unknownWord vern.scriptFix",
    );
    expect(rowFlags("tam", "undecided", wrongScript(undefined))).toBe("vern.word vern.unknownWord");
  });
});

describe("the swaps in words", () => {
  it("names each swapped letter with its script and code point, as PanGloss gave them", () => {
    expect(fixChangesText(RECORDED)).toBe("\u0430 (Cyrillic, U+0430) \u2192 a (Latin, U+0061)");
    expect(scriptChangesOf(RECORDED)).toHaveLength(1);
  });
  it("says nothing for a fix without swaps, and skips a malformed one", () => {
    expect(fixChangesText(wrongScript(undefined))).toBeUndefined();
    expect(
      scriptChangesOf(wrongScript({ fix: { word: "tay", changes: [{ from: "x" }, 3] } })),
    ).toEqual([]);
  });
});

describe("planFix", () => {
  const at = (path: string, start: number) => ({
    path,
    line: 0,
    column: start,
    start,
    end: start + 3,
  });
  it("lists exactly the word's kept places, by file then position, and counts the unlisted", () => {
    const found = {
      occurrences: [at("b.txt", 4), at("a.txt", 9), at("a.txt", 0)],
      count: 5,
      perFile: new Map([
        ["a.txt", 3],
        ["b.txt", 2],
      ]),
    };
    const plan = planFix("t\u0430y", "tay", found);
    expect(plan.sites.map((s) => `${s.path}:${s.start}`)).toEqual([
      "a.txt:0",
      "a.txt:9",
      "b.txt:4",
    ]);
    expect(plan.files).toBe(2);
    expect(plan.unlisted).toBe(2);
    expect(plan.replacement).toBe("tay");
  });
});

describe("stillTheWord and the FieldWorks guard", () => {
  it("compares as NFC so a decomposed spelling in the file still counts", () => {
    expect(stillTheWord("e\u0301", "\u00e9")).toBe(true);
    expect(stillTheWord("tay", "t\u0430y")).toBe(false);
  });
  it("never treats FieldWorks data as a place to write", () => {
    expect(isFieldWorksData("/home/x/Projects/tam/tam.fwdata")).toBe(true);
    expect(isFieldWorksData("C:\\ProgramData\\SIL\\FieldWorks\\Projects\\tam\\notes.txt")).toBe(
      true,
    );
    expect(isFieldWorksData("/home/x/work/stories/a.txt")).toBe(false);
  });
});
