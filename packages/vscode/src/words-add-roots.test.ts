import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClassSignature, FakeEngine, posSignature, readRoots } from "@vern/engine";
import { afterEach, describe, expect, it } from "vitest";
import { saveStems } from "./added-stems.ts";
import { addEach, addManySummary } from "./words-add-roots.ts";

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
    expect(o).toEqual({ added: ["ba", "cha", "da"], alreadyThere: [], refused: [], notes: [] });
    expect(fake.lexiconCalls).toBe(3);
    expect(stems()).toEqual(["ba", "cha", "da"]);
    const again = await addEach(["ba"], NOUN, save);
    expect(again.alreadyThere).toEqual(["ba"]);
    expect(again.added).toEqual([]);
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
      { word: "bad", reason: "the stem does not fit the class's shape", saved: true },
      { word: "gone", reason: "disk full", saved: false },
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
      addManySummary({ added: ["a"], alreadyThere: ["b"], refused: [], notes: [] }, 2, "Noun"),
    ).toBe("Vern: added 1 of 2 words as roots, class Noun. Already there: b.");
  });
});
