import type { Analysis, Morph } from "@vern/engine";
import { describe, expect, it } from "vitest";
import {
  glossTiersOf,
  headwordsOf,
  interlinearModels,
  interlinearOf,
  NULL_MARK,
} from "./interlinear.ts";
import {
  arabicWord,
  arabicWs,
  indonesianWs,
  membaca,
  membacanya,
  membacaz,
  sampleEntries,
} from "./sample.ts";

const keys = (m: { rows: { key: string }[] }) => m.rows.map((r) => r.key);
const texts = (m: ReturnType<typeof interlinearOf>, key: string) =>
  m.rows.find((r) => r.key === key)?.cells.map((c) => c.text);

describe("interlinearOf", () => {
  const [model] = interlinearModels(membaca, indonesianWs);

  it("lays a multi-morpheme analysis out as FLEx rows, one column per morph", () => {
    if (!model) throw new Error("model");
    expect(model.tab).toBe("A1");
    expect(model.columns).toBe(2);
    expect(keys(model)).toEqual(["word", "morphemes", "entries", "gloss", "gram"]);
    expect(model.rows.map((r) => r.label)).toEqual([
      "Word",
      "Morphemes",
      "Lex. Entries",
      "Lex. Gloss",
      "Lex. Gram. Info.",
    ]);
    expect(texts(model, "word")).toEqual(["membaca"]);
    expect(model.rows[0]?.span).toBe(true);
    expect(texts(model, "morphemes")).toEqual(["meⁿ", "baca"]);
    expect(texts(model, "entries")).toEqual(["meN", "baca"]);
    expect(texts(model, "gloss")).toEqual(["AV", "read"]);
    expect(texts(model, "gram")).toEqual(["v", "v"]);
    for (const r of model.rows.slice(1)) expect(r.cells).toHaveLength(2);
  });

  it("builds one model per analysis, headed A1, A2", () => {
    const models = interlinearModels(membacanya, indonesianWs);
    expect(models.map((m) => m.tab)).toEqual(["A1", "A2"]);
    expect(texts(models[0] as never, "gloss")).toEqual(["AV", "read"]);
    expect(texts(models[1] as never, "gloss")).toEqual(["AV2", "read"]);
  });

  it("omits rows no morph has data for and never invents Word Gloss or Word Cat.", () => {
    const base = membaca.analyses[0] as Analysis;
    const bare: Analysis = {
      ...base,
      morphs: base.morphs.map((m): Morph => {
        const { category: _c, ...rest } = m;
        return { ...rest, gloss: "", headword: "" };
      }),
    };
    const m = interlinearOf("membaca", "id", bare, indonesianWs);
    expect(keys(m)).toEqual(["word", "morphemes"]);
    expect(m.rows.map((r) => r.label)).not.toContain("Word Gloss");
    expect(m.rows.map((r) => r.label)).not.toContain("Word Cat.");
  });

  it("keeps an incomplete analysis aligned: missing glosses stay empty cells, not invented text", () => {
    const base = membaca.analyses[0] as Analysis;
    const [first, second] = base.morphs as [Morph, Morph];
    const { category: _c, ...noCat } = second;
    const partial: Analysis = { ...base, morphs: [{ ...first, gloss: "" }, noCat] };
    const m = interlinearOf("membaca", "id", partial, indonesianWs);
    expect(texts(m, "gloss")).toEqual(["", "read"]);
    expect(texts(m, "gram")).toEqual(["v", ""]);
    expect(m.rows.find((r) => r.key === "gram")?.cells).toHaveLength(2);
  });

  it("marks an empty form as a null affix and a guessed root by column", () => {
    const base = membaca.analyses[0] as Analysis;
    const [first, second] = base.morphs as [Morph, Morph];
    const m = interlinearOf(
      "x",
      "id",
      {
        ...base,
        guessed: true,
        morphs: [
          { ...first, form: "" },
          { ...second, guessed: true },
        ],
      },
      indonesianWs,
    );
    expect(texts(m, "morphemes")).toEqual([NULL_MARK, "baca"]);
    expect(m.rows[1]?.cells[0]?.isNull).toBe(true);
    expect(m.guessedColumns).toEqual([false, true]);
    expect(m.guessed).toBe(true);
  });

  it("gives a no-morph analysis only the word row and carries the slot and category as titles", () => {
    const base = membaca.analyses[0] as Analysis;
    expect(keys(interlinearOf("w", "id", { ...base, morphs: [] }, indonesianWs))).toEqual(["word"]);
    const [m] = interlinearModels(arabicWord, arabicWs);
    expect(m?.rows[1]?.cells.map((c) => c.title)).toContain(
      "inflectional, slot Possessor (optional)",
    );
    expect(m?.rows[1]?.cells[0]?.rtl).toBe(true);
    expect(interlinearModels(membacaz, indonesianWs)[0]?.guessedColumns).toContain(true);
    expect(model?.rows.find((r) => r.key === "gram")?.cells[0]?.title).toBe("Verb");
  });

  it("takes headwords from the index lookup, else the parse's bare headword", () => {
    const entry = sampleEntries.find((e) => e.id === "c0ea3a41-9c3c-4927-a464-82f99e378e8e");
    const heads = headwordsOf(
      membaca,
      (id) => (id === entry?.id ? entry : undefined),
      indonesianWs,
    );
    expect(heads).toEqual({ [entry?.id ?? ""]: "meN-" });
    const [m] = interlinearModels(membaca, indonesianWs, heads);
    expect(texts(m as never, "entries")).toEqual(["meN-", "baca"]);
  });

  it("marks only Added stem morphs, with an override title, and falls back to morphemes when entries are absent (#715)", () => {
    const base = membaca.analyses[0] as Analysis;
    const [prefix, root] = base.morphs as [Morph, Morph];
    const addedRoot: Morph = {
      ...root,
      form: "zog",
      headword: "zog",
      gloss: "tree",
      entryId: "",
      formId: "",
      msaId: "",
      suppliedEntry: "pgl_one",
    };
    const m = interlinearOf("mezog", "id", { ...base, morphs: [prefix, addedRoot] }, indonesianWs, {
      [prefix.entryId]: "meN-",
      official: "baca",
    });
    const entries = m.rows.find((r) => r.key === "entries")?.cells;
    const morphs = m.rows.find((r) => r.key === "morphemes")?.cells;
    expect(entries?.[0]?.added).toBeUndefined();
    expect(entries?.[0]?.title).toBeUndefined();
    expect(entries?.[1]?.added).toBe(true);
    expect(entries?.[1]?.title).toBe("Added stem");
    expect(morphs?.[0]?.added).toBeUndefined();
    expect(morphs?.[1]?.added).toBeUndefined();
    expect(morphs?.[1]?.title).toBe("stem (added stem)");
    expect(glossTiersOf(m)).toEqual({
      mb: "meⁿ-zog",
      ge: "AV-tree",
      ps: "v-v",
      morphemes: 2,
    });

    const override = interlinearOf(
      "mezog",
      "id",
      { ...base, morphs: [prefix, { ...addedRoot, entryId: "official" }] },
      indonesianWs,
      { official: "baca" },
    );
    expect(override.rows.find((r) => r.key === "entries")?.cells[1]?.title).toBe(
      "Added stem (replaces baca)",
    );

    const overrideNoHead = interlinearOf(
      "mezog",
      "id",
      { ...base, morphs: [prefix, { ...addedRoot, entryId: "official" }] },
      indonesianWs,
      {},
    );
    expect(overrideNoHead.rows.find((r) => r.key === "entries")?.cells[1]?.title).toBe(
      "Added stem (replaces a FieldWorks entry)",
    );

    const noEntries = interlinearOf(
      "zog",
      "id",
      {
        ...base,
        morphs: [{ ...addedRoot, headword: "", entryId: "official" }],
      },
      indonesianWs,
      { official: "baca" },
    );
    expect(noEntries.rows.find((r) => r.key === "entries")).toBeUndefined();
    const fallback = noEntries.rows.find((r) => r.key === "morphemes")?.cells[0];
    expect(fallback?.added).toBe(true);
    expect(fallback?.title).toBe("stem; Added stem (replaces baca)");
  });
});

describe("glossTiersOf", () => {
  it("writes the model's rows as aligned tier words, affix markers from the entries row", () => {
    const [model] = interlinearModels(membaca, indonesianWs, {
      [membaca.analyses[0]?.morphs[0]?.entryId ?? ""]: "meN-",
    });
    if (!model) throw new Error("model");
    const t = glossTiersOf(model);
    expect(t).toEqual({ mb: "meⁿ-baca", ge: "AV-read", ps: "v-v", morphemes: 2 });
  });
  it("is undefined without morphemes and writes ? for a missing gloss", () => {
    const base = membaca.analyses[0] as Analysis;
    const none = interlinearOf("x", "id", { ...base, morphs: [] }, indonesianWs);
    expect(glossTiersOf(none)).toBeUndefined();
    const m = interlinearOf(
      "x",
      "id",
      {
        ...base,
        morphs: base.morphs.map((x) => ({ ...x, gloss: "", category: undefined })),
      } as Analysis,
      indonesianWs,
    );
    expect(glossTiersOf(m)?.ge).toBe("?-?");
  });
});
