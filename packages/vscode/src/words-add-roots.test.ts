import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClassSignature, FakeEngine, posSignature, readRoots } from "@vern/engine";
import { afterEach, describe, expect, it } from "vitest";
import { saveStems } from "./added-stems.ts";
import {
  addEach,
  addManySummary,
  addOneMessage,
  executeUndoBatch,
  leftOutNotes,
  lineOfFirstAddedEntry,
  removeRootsById,
  shouldPromptGloss,
  stopReason,
  undoRootsMessage,
  unknownRows,
  wordsOfProject,
} from "./words-add-roots.ts";

const NOUN: ClassSignature = posSignature({ id: "n", label: "Noun" }, 3);

describe("Add Root for several words", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const setup = async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-many-"));
    dirs.push(dir);
    const fake = new FakeEngine({ analyses: {}, known: [], stems: {} });
    await fake.loadProject("/p");
    const save = (item: { stem: string; gloss: string; class: ClassSignature }) =>
      saveStems(
        {
          engineFor: async () => ({ ok: true, value: fake }),
          store: () => ({
            ok: true,
            value: { workspaceDir: dir, lang: "sw", grammarName: "g", glossLanguage: "en" },
          }),
        },
        "/p",
        [item],
      );
    const stems = () => {
      const r = readRoots(dir, "sw");
      return r.ok ? (r.value?.entries.map((e) => e.stem).sort() ?? []) : [];
    };
    return { fake, save, stems };
  };

  it("sends the lexicon once per stem and writes them all with one class", async () => {
    const { fake, save, stems } = await setup();
    const o = await addEach(["ba", "cha", "da"], NOUN, save);
    expect(o.added).toEqual(["ba", "cha", "da"]);
    expect(o.addedIds).toHaveLength(3);
    expect(o.alreadyThere).toEqual([]);
    expect(o.refused).toEqual([]);
    expect(o.notes).toEqual([]);
    expect(o.stopped).toBeUndefined();
    expect(fake.lexiconCalls).toBe(3);
    expect(stems()).toEqual(["ba", "cha", "da"]);
    const again = await addEach(["ba"], NOUN, save);
    expect(again.alreadyThere).toEqual(["ba"]);
    expect(again.added).toEqual([]);
    expect(again.addedIds).toEqual([]);
  });

  it("keeps going past a word that fails or that PanGloss cannot use, and keeps the reason", async () => {
    const { save } = await setup();
    const o = await addEach(["ba", "bad", "gone", "cha"], NOUN, async (item) => {
      if (item.stem === "gone") return { ok: false, error: { code: "io", message: "disk full" } };
      const r = await save(item);
      if (!r.ok || !r.value.applied.ok || item.stem !== "bad") return r;
      const id = r.value.written.added[0]?.id as string;
      return {
        ok: true,
        value: {
          ...r.value,
          applied: {
            ok: true,
            value: {
              ...r.value.applied.value,
              inactiveEntries: [id],
              inactive: [{ id, stem: "bad", diagnostics: ["invalidShape"] }],
            },
          },
        },
      };
    });
    expect(o.added).toEqual(["ba", "cha"]);
    expect(o.refused).toEqual([
      { word: "bad", reason: "the stem does not fit the class's shape", kind: "unusable" },
      { word: "gone", reason: "disk full", kind: "not-added" },
    ]);
  });

  it("says a refusal of the whole lexicon for each word, and the summary groups words by reason", async () => {
    const { save } = await setup();
    const o = await addEach(["ba", "cha"], NOUN, async (item) => {
      const r = await save(item);
      return r.ok
        ? {
            ok: true,
            value: {
              ...r.value,
              applied: { ok: false, error: { code: "lexicon_unavailable", message: "no roots" } },
            },
          }
        : r;
    });
    expect(o.refused.map((r) => r.word)).toEqual(["ba", "cha"]);
    expect(addManySummary(o, 2, "Noun")).toBe(
      "Vern: added 0 of 2 words as roots, class Noun. Saved, but PanGloss cannot use: ba, cha: This grammar cannot hold added stems: no roots.",
    );
    expect(
      addManySummary(
        { added: ["a"], addedIds: ["id-a"], alreadyThere: ["b"], refused: [], notes: [] },
        2,
        "Noun",
      ),
    ).toBe("Vern: added 1 of 2 words as roots, class Noun. Already there: b.");
  });

  const failing = async (dir: string, lang: string) => {
    const fake = new FakeEngine({ analyses: {}, known: [], stems: {} });
    await fake.loadProject("/p");
    let calls = 0;
    return (item: { stem: string; gloss: string; class: ClassSignature }) =>
      saveStems(
        {
          // The serve dies at the second word and does not come back.
          engineFor: async () =>
            ++calls > 1
              ? { ok: false, error: { code: "exited", message: "pangloss stopped." } }
              : { ok: true, value: fake },
          store: () => ({
            ok: true,
            value: { workspaceDir: dir, lang, grammarName: "g", glossLanguage: "en" },
          }),
        },
        "/p",
        [item],
      );
  };

  it("says a root was saved when the engine is lost, and the summary agrees with the roots file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-many-"));
    dirs.push(dir);
    const o = await addEach(["ba", "cha"], NOUN, await failing(dir, "sw"));
    const read = readRoots(dir, "sw");
    expect(read.ok && read.value?.entries.map((e) => e.stem).sort()).toEqual(["ba", "cha"]);
    expect(o.refused).toEqual([{ word: "cha", reason: "pangloss stopped.", kind: "unasked" }]);
    expect(addManySummary(o, 2, "Noun")).toBe(
      "Vern: added 1 of 2 words as roots, class Noun. Saved, but PanGloss could not be asked (it reads the roots at its next start): cha: pangloss stopped.",
    );
    expect(addOneMessage(o, "cha", "Noun", "r.json")).toBe(
      'Vern: saved "cha" to r.json, but PanGloss could not be asked (pangloss stopped); it reads the roots at its next start.',
    );
  });

  it("finishes the list when a save throws", async () => {
    const { save } = await setup();
    const o = await addEach(["ba", "boom", "cha"], NOUN, (item) => {
      if (item.stem === "boom") throw new Error("no such thing");
      return save(item);
    });
    expect(o.added).toEqual(["ba", "cha"]);
    expect(o.refused).toEqual([{ word: "boom", reason: "no such thing", kind: "failed" }]);
    expect(addOneMessage(o, "boom", "Noun", "")).toBe(
      'Vern: adding "boom" failed, and it may or may not be in the roots file: no such thing.',
    );
  });

  it("names the output channel early when the summary is too long for a notification", () => {
    const words = Array.from({ length: 60 }, (_, i) => `word${i}`);
    const long = addManySummary(
      { added: [], addedIds: [], alreadyThere: words, refused: [], notes: [] },
      60,
      "Noun",
    );
    expect(long).toMatch(
      /^Vern: added 0 of 60 words as roots, class Noun\. The whole list is in the "Vern Roots" output\./,
    );
  });

  it("takes the unknown and undecided rows of a selection and counts what it leaves out", () => {
    const node = (word: string, group: string, project = "/p") => ({
      kind: "word",
      project,
      group,
      row: { word, verdict: { class: "unknown", bucket: "unknown" } },
    });
    const picked = unknownRows([
      node("a", "unknown"),
      node("b", "undecided"),
      node("c", "accepted"),
      node("a", "unknown", "/q"),
      { kind: "group", project: "/p" },
    ]);
    expect(picked.rows.map((r) => r.word)).toEqual(["a", "b", "a"]);
    expect(picked.leftOut).toBe(2);
    const here = wordsOfProject(picked.rows, (p) => p === "/p");
    expect(here).toEqual({ words: ["a", "b"], elsewhere: 1 });
    expect(leftOutNotes(here.elsewhere, picked.leftOut)).toEqual([
      "1 word of another project left out",
      "2 selected rows not an unknown word, left out",
    ]);
    expect(leftOutNotes(0, 0)).toEqual([]);
  });

  it("prompts for optional gloss on interactive and Words-view calls, but skips when tests pass classId or gloss (#571)", () => {
    expect(shouldPromptGloss(undefined)).toBe(true);
    expect(shouldPromptGloss({})).toBe(true);
    expect(shouldPromptGloss({ gloss: undefined, classId: undefined })).toBe(true);
    expect(shouldPromptGloss({ classId: "n" })).toBe(false);
    expect(shouldPromptGloss({ gloss: "book" })).toBe(false);
    expect(shouldPromptGloss({ gloss: "" })).toBe(false);
  });

  it("finds the line of the first newly added entry in serialized roots JSON (#571)", () => {
    const json = JSON.stringify(
      {
        entries: [
          { id: "old-1", stem: "new-1" },
          { id: "new-1", stem: "beta" },
        ],
      },
      null,
      2,
    );
    const expectedLine = json.split("\n").findIndex((l) => l.includes('"id": "new-1"'));
    expect(lineOfFirstAddedEntry(json, ["new-1"])).toBe(expectedLine);
    expect(lineOfFirstAddedEntry(json, ["missing"])).toBe(0);
    expect(lineOfFirstAddedEntry(json, [])).toBe(0);
  });

  it("stops cleanly when cancelled or when the project switches or closes mid-batch (#572)", async () => {
    const { save, stems } = await setup();
    let cancelled = false;
    const o = await addEach(
      ["ba", "cha", "da"],
      NOUN,
      async (item) => {
        const r = await save(item);
        if (item.stem === "ba") cancelled = true;
        return r;
      },
      { shouldStop: () => stopReason(cancelled, "/p", "/p") },
    );
    expect(o.added).toEqual(["ba"]);
    expect(o.addedIds).toHaveLength(1);
    expect(o.stopped).toEqual({ reason: "cancelled", remaining: ["cha", "da"] });
    expect(stems()).toEqual(["ba"]);
    expect(addManySummary(o, 3, "Noun")).toBe(
      "Vern: added 1 of 3 words as roots, class Noun. Stopped (cancelled); 2 words were not added: cha, da.",
    );

    let current: string | undefined = "/p";
    const switched = await addEach(
      ["cha", "da", "fa"],
      NOUN,
      async (item) => {
        const r = await save(item);
        if (item.stem === "cha") current = "/other";
        return r;
      },
      { shouldStop: () => stopReason(false, "/p", current) },
    );
    expect(switched.added).toEqual(["cha"]);
    expect(switched.stopped).toEqual({ reason: "project-switched", remaining: ["da", "fa"] });
    expect(addManySummary(switched, 3, "Noun")).toBe(
      "Vern: added 1 of 3 words as roots, class Noun. Stopped because the active project was switched; 2 words were not added: da, fa.",
    );

    const closed = await addEach(["da"], NOUN, save, {
      shouldStop: () => stopReason(false, "/p", undefined),
    });
    expect(closed.added).toEqual([]);
    expect(closed.stopped).toEqual({ reason: "project-closed", remaining: ["da"] });
    expect(addManySummary(closed, 1, "Noun")).toBe(
      "Vern: added 0 of 1 word as roots, class Noun. Stopped because the active project was closed; 1 word was not added: da.",
    );
  });

  it("removes only the exact entries added in a batch on Undo and reports already-removed ids (#572)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-undo-"));
    dirs.push(dir);
    const fake = new FakeEngine({ analyses: {}, known: [], stems: {} });
    await fake.loadProject("/p");
    const target = { workspaceDir: dir, lang: "sw", grammarName: "g", glossLanguage: "en" };
    const save = (item: { stem: string; gloss: string; class: ClassSignature }) =>
      saveStems(
        {
          engineFor: async () => ({ ok: true, value: fake }),
          store: () => ({ ok: true, value: target }),
        },
        "/p",
        [item],
      );

    const initial = await addEach(["keep"], NOUN, save);
    expect(initial.addedIds).toHaveLength(1);
    const batch = await addEach(["ba", "cha", "keep"], NOUN, save);
    expect(batch.added).toEqual(["ba", "cha"]);
    expect(batch.alreadyThere).toEqual(["keep"]);
    expect(batch.addedIds).toHaveLength(2);

    const undone = removeRootsById(target, batch.addedIds);
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect([...undone.value.removed].sort()).toEqual([...batch.addedIds].sort());
    expect(undone.value.missing).toEqual([]);
    const after = readRoots(dir, "sw");
    expect(after.ok && after.value?.entries.map((e) => e.stem)).toEqual(["keep"]);
    expect(undoRootsMessage(undone.value, "Noun")).toBe("Vern: undid 2 added roots (class Noun).");

    const again = removeRootsById(target, batch.addedIds);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.value.removed).toEqual([]);
    expect(again.value.missing).toEqual(batch.addedIds);
    expect(undoRootsMessage(again.value, "Noun")).toBe(
      "Vern: none of those Noun roots are still in the roots file; nothing changed. 2 entries had already been removed.",
    );
  });

  it("re-checks the active project after awaits and catches rejections during Undo (#572)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-undo-race-"));
    dirs.push(dir);
    const fake = new FakeEngine({ analyses: {}, known: [], stems: {} });
    await fake.loadProject("/p");
    const target = { workspaceDir: dir, lang: "sw", grammarName: "g", glossLanguage: "en" };
    const save = (item: { stem: string; gloss: string; class: ClassSignature }) =>
      saveStems(
        {
          engineFor: async () => ({ ok: true, value: fake }),
          store: () => ({ ok: true, value: target }),
        },
        "/p",
        [item],
      );

    // Switch project while awaiting engineFor: lexicon, lexiconTaken, and accepted must not fire.
    const batch1 = await addEach(["alpha"], NOUN, save);
    let current1: string | undefined = "/p";
    let lexiconCalls1 = 0;
    let taken1 = 0;
    let accepted1 = 0;
    const res1 = await executeUndoBatch("/p", target, batch1.addedIds, "Noun", {
      currentProject: () => current1,
      engineFor: async () => {
        current1 = "/other";
        return {
          ok: true,
          value: {
            lexicon: async () => {
              lexiconCalls1++;
              return { ok: true, value: {} };
            },
          },
        };
      },
      lexiconTaken: () => {
        taken1++;
      },
      accepted: async () => {
        accepted1++;
      },
    });
    expect(lexiconCalls1).toBe(0);
    expect(taken1).toBe(0);
    expect(accepted1).toBe(0);
    expect(res1.warn).toBe(true);
    expect(res1.message).toContain("when that project is opened");

    // Switch project while awaiting lexicon: lexiconTaken and accepted must not fire.
    const batch2 = await addEach(["beta"], NOUN, save);
    let current2: string | undefined = "/p";
    let taken2 = 0;
    let accepted2 = 0;
    const res2 = await executeUndoBatch("/p", target, batch2.addedIds, "Noun", {
      currentProject: () => current2,
      engineFor: async () => ({
        ok: true,
        value: {
          lexicon: async () => {
            current2 = "/other";
            return { ok: true, value: {} };
          },
        },
      }),
      lexiconTaken: () => {
        taken2++;
      },
      accepted: async () => {
        accepted2++;
      },
    });
    expect(taken2).toBe(0);
    expect(accepted2).toBe(0);
    expect(res2.warn).toBe(true);
    expect(res2.message).toContain("when that project is opened");

    // Rejecting engineFor is caught and reported as a warning instead of rejecting unhandled.
    const batch3 = await addEach(["gamma"], NOUN, save);
    const res3 = await executeUndoBatch("/p", target, batch3.addedIds, "Noun", {
      currentProject: () => "/p",
      engineFor: async () => {
        throw new Error("engine boom");
      },
      lexiconTaken: () => {},
      accepted: async () => {},
    });
    expect(res3.warn).toBe(true);
    expect(res3.message).toContain("PanGloss could not be updated: engine boom");
  });
});
