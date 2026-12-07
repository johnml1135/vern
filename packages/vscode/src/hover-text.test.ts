import type { WordAnalysis } from "@vern/engine";
import type { Entry, WsInfo } from "@vern/fieldworks/types";
import { describe, expect, it } from "vitest";
import { hoverMarkdown, md } from "./hover-text.ts";

const ws: WsInfo[] = [
  { id: "id", kind: "vern", rtl: false, isDefault: true, ldml: "none" },
  { id: "en", kind: "analysis", rtl: false, isDefault: true, ldml: "none" },
];

const entries: Record<string, Entry> = {
  e1: {
    id: "e1",
    headword: { id: "meN-" },
    lexemeForm: { id: "meN" },
    morphType: {},
    allomorphs: [],
    senses: [
      { id: "s0", gloss: { en: "other" } },
      { id: "s1", gloss: { en: "AV" }, posAbbr: { en: "v" } },
    ],
    entryRefs: [],
  },
};

const word: WordAnalysis = {
  word: "membaca",
  detail: "full",
  status: "ok",
  analyses: [
    {
      id: "a0",
      index: 0,
      surface: "mem+?baca",
      guessed: false,
      morphs: [
        {
          form: "meⁿ",
          formWs: "id",
          headword: "meN",
          gloss: "AV",
          glossWs: "en",
          kind: "inflectional",
          guessed: false,
          entryId: "e1",
          formId: "f1",
          msaId: "m1",
          senseId: "s1",
        },
      ],
    },
  ],
  capped: false,
  guessed: false,
  workSteps: 0,
  elapsedMs: 0,
};

describe("hoverMarkdown", () => {
  it("lists morphs, glosses, the headword and the parse-chosen sense", () => {
    const text = hoverMarkdown(word, (id) => entries[id], ws, "command:vern.showAnalysis");
    expect(text).toContain("**membaca** · parsed (1)");
    expect(text).toContain("1. `meⁿ` *AV*");
    expect(text).toContain("   - **meN\\-** — AV (v)");
    expect(text).not.toContain("other");
    expect(text).toContain("[Open in panel](command:vern.showAnalysis)");
  });

  it("says unparsed with no lines and caps the analyses it lists", () => {
    const none = hoverMarkdown(
      { ...word, status: "no-parse", analyses: [] },
      () => undefined,
      ws,
      "command:x",
    );
    expect(none).toContain("unparsed");
    const a0 = word.analyses[0];
    if (!a0) throw new Error("fixture");
    const many = {
      ...word,
      analyses: [0, 1, 2, 3, 4].map((i) => ({ ...a0, id: `a${i}`, index: i })),
    };
    const text = hoverMarkdown(many, () => undefined, ws, "command:x");
    expect(text).toContain("*2 more in the panel*");
    expect(text).not.toContain("4. ");
  });

  it("escapes markdown from project text", () => {
    expect(md("a*b_[c]\nd")).toBe("a\\*b\\_\\[c\\] d");
  });
});
