import type { WordVerdict } from "@vern/engine";
import { describe, expect, it } from "vitest";
import {
  fileHeaderCount,
  filesNeedingRescan,
  groupSitesByFile,
  isFieldWorksData,
  type PreviewNode,
  planFix,
  reconcilePreviewSelection,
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
    expect(plan.perFile).toEqual(
      new Map([
        ["a.txt", 3],
        ["b.txt", 2],
      ]),
    );
    expect(filesNeedingRescan(plan)).toEqual(["a.txt", "b.txt"]);
    expect(plan.replacement).toBe("tay");
  });

  it("groups sites by file and identifies only files missing occurrences past the cap (#561)", () => {
    const sites = [at("a.txt", 0), at("a.txt", 4), at("b.txt", 2)];
    expect(groupSitesByFile(sites).map((g) => [g.path, g.sites.length])).toEqual([
      ["a.txt", 2],
      ["b.txt", 1],
    ]);
    const plan = planFix("t\u0430y", "tay", {
      occurrences: sites,
      count: 4,
      perFile: new Map([
        ["a.txt", 2],
        ["b.txt", 2],
      ]),
    });
    expect(filesNeedingRescan(plan)).toEqual(["b.txt"]);
    expect(fileHeaderCount(3, 3)).toBe("3 places");
    expect(fileHeaderCount(2, 3)).toBe("2 of 3 places");
    expect(fileHeaderCount(1, 1)).toBe("1 place");
  });
});

describe("reconcilePreviewSelection (#561)", () => {
  const ha: PreviewNode = { filePath: "a.txt", isFileHeader: true };
  const a1: PreviewNode = { filePath: "a.txt" };
  const a2: PreviewNode = { filePath: "a.txt" };
  const hb: PreviewNode = { filePath: "b.txt", isFileHeader: true };
  const b1: PreviewNode = { filePath: "b.txt" };
  const all = [ha, a1, a2, hb, b1];

  it("unticking a file header clears all places in that file", () => {
    const next = reconcilePreviewSelection(all, all, [a1, a2, hb, b1]);
    expect(next).toEqual([hb, b1]);
  });

  it("ticking a file header selects all places in that file", () => {
    const prev = [hb, b1];
    const next = reconcilePreviewSelection(all, prev, [ha, hb, b1]);
    expect(next).toEqual(all);
  });

  it("unticking one place unchecks its header without affecting siblings or other files", () => {
    const next = reconcilePreviewSelection(all, all, [ha, a2, hb, b1]);
    expect(next).toEqual([a2, hb, b1]);
  });

  it("re-ticking the last missing place re-checks its file header", () => {
    const prev = [a2, hb, b1];
    const next = reconcilePreviewSelection(all, prev, [a1, a2, hb, b1]);
    expect(next).toEqual(all);
  });

  it("re-ticking a partially selected file header selects all its places", () => {
    const prev = [a2, hb, b1];
    const next = reconcilePreviewSelection(all, prev, [ha, a2, hb, b1]);
    expect(next).toEqual(all);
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
