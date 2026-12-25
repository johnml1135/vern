// What the Analysis panel is told of an Added stem (vern#710, #714).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acceptRoots,
  type LexiconDocument,
  type PanGlossEngine,
  posSignature,
  readRoots,
  type WordAnalysis,
} from "@vern/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addedStemCards,
  addedStemState,
  removeStem,
  restoreStem,
  runEditStemForm,
} from "./added-stems.ts";

const sig = (id: string, label: string) => ({
  id,
  pos: { id: label, label },
  features: [],
  mpr: [],
  canonicalEncoding: "",
  entryCount: 1,
});
const entry = (id: string, gloss: string, signatures: string[]) => ({
  id,
  stem: "zog",
  gloss,
  signatures,
});
const doc = (...entries: ReturnType<typeof entry>[]) =>
  ({
    signatures: [sig("n", "Noun"), sig("v", "Verb")],
    entries,
  }) as unknown as LexiconDocument;
const analysis = (...supplied: (string | undefined)[]) =>
  ({
    analyses: [{ morphs: supplied.map((suppliedEntry) => ({ suppliedEntry })) }],
  }) as unknown as WordAnalysis;

const file = ".pangloss/roots.id.json";

describe("addedStemCards", () => {
  it("gives the analysed stem by id with its classes and file, not another of the same form", () => {
    const d = doc(entry("pgl_one", "tree", ["n"]), entry("pgl_two", "bush", ["n", "v"]));
    expect(addedStemCards(analysis("pgl_two", undefined), d, file)).toEqual({
      pgl_two: { stem: "zog", gloss: "bush", classes: ["Noun", "Verb"], file },
    });
  });

  it("leaves out a stem that was removed, and reads nothing for a word with none", () => {
    expect(addedStemCards(analysis("pgl_gone"), doc(), file)).toEqual({});
    expect(addedStemCards(analysis("pgl_one"), undefined, file)).toEqual({});
  });
});

describe("addedStemState", () => {
  it("says the file cannot be read, rather than that the stem is gone", () => {
    expect(addedStemState(analysis("pgl_one"), { doc: undefined, file })).toEqual({
      addedStemsUnreadable: file,
    });
  });

  it("gives the cards of a file that reads, and nothing for a word with no added stem", () => {
    const d = doc(entry("pgl_one", "tree", ["n"]));
    expect(addedStemState(analysis("pgl_one"), { doc: d, file })).toEqual({
      addedStems: { pgl_one: { stem: "zog", gloss: "tree", classes: ["Noun"], file } },
    });
    expect(addedStemState(analysis(undefined), { doc: undefined, file })).toEqual({});
    expect(addedStemState(analysis("pgl_one"), undefined)).toEqual({ addedStems: {} });
  });
});

describe("editing, removing, and restoring an Added stem (#714)", () => {
  const dirs: string[] = [];
  const mkWs = () => {
    const d = mkdtempSync(join(tmpdir(), "vern-stem-edit-"));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  const NOUN = posSignature({ id: "pos-n", label: "Noun" }, 5);
  const VERB = posSignature({ id: "pos-v", label: "Verb" }, 9);

  const setupWs = () => {
    const ws = mkWs();
    const target = {
      workspaceDir: ws,
      lang: "id",
      grammarName: "Demo",
      glossLanguage: "en",
    };
    const accepted = acceptRoots(target, [{ stem: "zog", gloss: "tree", class: NOUN }]);
    if (!accepted.ok) throw new Error(accepted.error.message);
    const id = accepted.value.added[0]?.id;
    if (!id) throw new Error("expected added entry id");
    const lexicon = vi.fn(async (_doc: LexiconDocument) => ({
      ok: true as const,
      value: {
        grammarFingerprint: "fp-new",
        activeCount: 1,
        inactiveCount: 0,
        inactive: [],
      },
    }));
    const inventory = vi.fn(async () => ({
      ok: true as const,
      value: {
        stemClasses: [
          { ...NOUN, info: { name: "Noun", parts: [], sampleRoots: ["rumah"] } },
          { ...VERB, info: { name: "Verb", parts: [], sampleRoots: ["baca"] } },
        ],
      },
    }));
    const engine = { lexicon, inventory } as unknown as PanGlossEngine;
    const deps = {
      store: () => ({ ok: true as const, value: target }),
      engineFor: async () => ({ ok: true as const, value: engine }),
    };
    return { ws, target, id, lexicon, inventory, deps };
  };

  it("edits form, word class, and gloss in place (preserving id) and re-syncs PanGloss", async () => {
    const t = setupWs();
    const seenDefaults: { currentIds?: readonly string[]; stem?: string; gloss?: string } = {};
    const out = await runEditStemForm(t.deps, "proj", t.id, {
      async pickClass(choices, currentIds) {
        seenDefaults.currentIds = currentIds;
        // Current class sits first.
        expect(choices[0]?.signature.id).toBe(NOUN.id);
        return choices.find((c) => c.signature.id === VERB.id);
      },
      async askStem({ value, validate }) {
        seenDefaults.stem = value;
        expect(validate("   ")).toBe("A stem is needed.");
        expect(validate("zoga")).toBeUndefined();
        return "  zoga ";
      },
      async askGloss({ value }) {
        seenDefaults.gloss = value;
        return "walk";
      },
    });
    expect(seenDefaults).toEqual({ currentIds: [NOUN.id], stem: "zog", gloss: "tree" });
    expect(out.ok && !out.value.cancelled && !out.value.unchanged).toBe(true);
    const read = readRoots(t.ws, "id");
    expect(read.ok && read.value?.entries).toHaveLength(1);
    expect(read.ok && read.value?.entries[0]).toMatchObject({
      id: t.id,
      stem: "zoga",
      gloss: "walk",
      signatures: [VERB.id],
    });
    expect(read.ok && read.value?.sourceGrammarFingerprint).toBe("fp-new");
    expect(t.lexicon).toHaveBeenCalledTimes(1);
    expect(t.lexicon.mock.calls[0]?.[0].entries[0]?.stem).toBe("zoga");
  });

  it("leaves the roots file untouched when Escape cancels any prompt", async () => {
    const t = setupWs();
    const before = readRoots(t.ws, "id");
    for (const step of ["class", "stem", "gloss"] as const) {
      const out = await runEditStemForm(t.deps, "proj", t.id, {
        pickClass: async (choices) => (step === "class" ? undefined : choices[0]),
        askStem: async () => (step === "stem" ? undefined : "other"),
        askGloss: async () => (step === "gloss" ? undefined : "other"),
      });
      expect(out).toEqual({ ok: true, value: { cancelled: true } });
    }
    expect(readRoots(t.ws, "id")).toEqual(before);
    expect(t.lexicon).not.toHaveBeenCalled();
  });

  it("skips writing when form, class, and gloss are unchanged", async () => {
    const t = setupWs();
    const out = await runEditStemForm(t.deps, "proj", t.id, {
      pickClass: async (choices) => choices[0],
      askStem: async ({ value }) => value,
      askGloss: async ({ value }) => value,
    });
    expect(out).toEqual({ ok: true, value: { cancelled: false, unchanged: true } });
    expect(t.lexicon).not.toHaveBeenCalled();
  });

  it("removes a stem, syncs PanGloss, and restores it cleanly on Undo", async () => {
    const t = setupWs();
    const removed = await removeStem(t.deps, "proj", t.id);
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(readRoots(t.ws, "id")).toMatchObject({ ok: true, value: { entries: [] } });
    expect(t.lexicon).toHaveBeenCalledTimes(1);
    expect(t.lexicon.mock.calls[0]?.[0].entries).toEqual([]);

    const restored = await restoreStem(
      t.deps,
      "proj",
      removed.value.entry,
      removed.value.removedSignatures,
    );
    expect(restored.ok).toBe(true);
    const read = readRoots(t.ws, "id");
    expect(read.ok && read.value?.entries[0]).toMatchObject({
      id: t.id,
      stem: "zog",
      gloss: "tree",
      signatures: [NOUN.id],
    });
    expect(t.lexicon).toHaveBeenCalledTimes(2);
    expect(t.lexicon.mock.calls[1]?.[0].entries[0]?.id).toBe(t.id);
  });
});
