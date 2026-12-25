import { describe, expect, it, vi } from "vitest";
import { entryFromEngine, entryFromLexiconItem, wsInfoFromReady } from "../src/index.ts";

describe("wsInfoFromReady", () => {
  it("returns undefined when ready or writingSystems is absent", () => {
    expect(wsInfoFromReady(undefined)).toBeUndefined();
    expect(wsInfoFromReady({})).toBeUndefined();
  });

  it("maps vernacular and analysis entries including LDML exemplar, auxiliary, and punctuation arrays", () => {
    expect(
      wsInfoFromReady({
        writingSystems: {
          vernacular: [
            {
              tag: "ar",
              direction: "rtl",
              defaultFont: "Scheherazade New",
              default: true,
              exemplar: ["ا", "ب"],
              auxiliary: ["پ"],
              punctuation: ["،", "۔"],
            },
            { tag: "ar-Latn" },
          ],
          analysis: [{ tag: "en", direction: "ltr", default: true }, { tag: "fr" }],
        },
      }),
    ).toEqual([
      {
        id: "ar",
        kind: "vern",
        rtl: true,
        direction: "rtl",
        fontFamily: "Scheherazade New",
        isDefault: true,
        exemplar: ["ا", "ب"],
        auxiliary: ["پ"],
        punctuation: ["،", "۔"],
        ldml: "project",
      },
      {
        id: "ar-Latn",
        kind: "vern",
        rtl: false,
        isDefault: false,
        ldml: "none",
      },
      {
        id: "en",
        kind: "analysis",
        rtl: false,
        direction: "ltr",
        isDefault: true,
        ldml: "project",
      },
      {
        id: "fr",
        kind: "analysis",
        rtl: false,
        isDefault: false,
        ldml: "none",
      },
    ]);
  });

  it("falls back to index 0 as default only when no entry declares default explicitly", () => {
    expect(
      wsInfoFromReady({
        writingSystems: {
          vernacular: [{ tag: "ta" }, { tag: "ta-Latn" }],
          analysis: [{ tag: "en" }, { tag: "fr", default: true }],
        },
      }),
    ).toEqual([
      { id: "ta", kind: "vern", rtl: false, isDefault: true, ldml: "none" },
      { id: "ta-Latn", kind: "vern", rtl: false, isDefault: false, ldml: "none" },
      { id: "en", kind: "analysis", rtl: false, isDefault: false, ldml: "none" },
      { id: "fr", kind: "analysis", rtl: false, isDefault: true, ldml: "none" },
    ]);

    // All explicit `default: false` still falls back to index 0 as default.
    expect(
      wsInfoFromReady({
        writingSystems: {
          vernacular: [
            { tag: "ta", default: false },
            { tag: "ta-Latn", default: false },
          ],
          analysis: [],
        },
      }),
    ).toEqual([
      { id: "ta", kind: "vern", rtl: false, isDefault: true, ldml: "none" },
      { id: "ta-Latn", kind: "vern", rtl: false, isDefault: false, ldml: "none" },
    ]);
  });
});

describe("entryFromLexiconItem & entryFromEngine", () => {
  const sampleItem = {
    id: "E1",
    headword: { ta: "செல்" },
    citationForm: { ta: "செல்" },
    lexemeForm: { ta: "செல்" },
    homograph: 1,
    morphType: { en: "root" },
    allomorphs: [{ id: "a1", form: { ta: "செல்" }, morphType: { en: "root" } }],
    msas: [{ id: "m1", kind: "stem" as const, partOfSpeech: "v" }],
    senses: [{ id: "s1", msaId: "m1", gloss: { en: "go" }, posAbbr: { en: "v" } }],
  };

  it("projects LexiconEntryItem into Entry without msas and with empty entryRefs", () => {
    expect(entryFromLexiconItem(sampleItem)).toEqual({
      id: "E1",
      headword: { ta: "செல்" },
      citationForm: { ta: "செல்" },
      lexemeForm: { ta: "செல்" },
      homograph: 1,
      morphType: { en: "root" },
      allomorphs: [{ id: "a1", form: { ta: "செல்" }, morphType: { en: "root" } }],
      senses: [{ id: "s1", msaId: "m1", gloss: { en: "go" }, posAbbr: { en: "v" } }],
      entryRefs: [],
    });
  });

  it("uses lexiconEntry when ready and falls back only when unavailable or failing", async () => {
    const lexiconEntry = vi.fn(async () => ({
      ok: true as const,
      value: { entries: [sampleItem] },
    }));
    const fallback = { entry: vi.fn(() => undefined) };

    expect(
      (
        await entryFromEngine(
          {
            state: { kind: "ready", project: "/p", loadMs: 0, capabilities: ["lexiconEntry"] },
            lexiconEntry,
          },
          "e1",
          fallback,
        )
      )?.id,
    ).toBe("E1");
    expect(lexiconEntry).toHaveBeenCalledWith({ entryIds: ["e1"] });
    expect(fallback.entry).not.toHaveBeenCalled();

    // Missing entry returned by ok lexiconEntry does not fall back to index.
    const empty = vi.fn(async () => ({ ok: true as const, value: { entries: [] } }));
    expect(await entryFromEngine({ lexiconEntry: empty }, "missing", fallback)).toBeUndefined();
    expect(fallback.entry).not.toHaveBeenCalled();

    // Idle engine skips lexiconEntry and uses fallback.
    const idleCall = vi.fn();
    expect(
      await entryFromEngine({ state: { kind: "idle" }, lexiconEntry: idleCall }, "e1", fallback),
    ).toBeUndefined();
    expect(idleCall).not.toHaveBeenCalled();
    expect(fallback.entry).toHaveBeenCalledWith("e1");
  });
});
