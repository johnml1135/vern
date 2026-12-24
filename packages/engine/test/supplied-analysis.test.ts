// A word built on an Added stem, as PanGloss v0.50.0 traces it (PanGloss#1582): the root has no FieldWorks ids, only
// `identity.suppliedEntry`. The morphs are trimmed from a real reply on the public tam sample.
import { describe, expect, it } from "vitest";
import type { LexiconDocument } from "../src/roots/types.ts";
import { mapFull, nameSupplied } from "../src/trace-details.ts";

const root = {
  form: null,
  gloss: null,
  headword: null,
  msa: null,
  slot: null,
  identity: {
    entryId: null,
    formId: null,
    msaId: null,
    quality: "synthetic",
    suppliedEntry: "pgl_one",
  },
};
const suffix = {
  form: { text: "யை", writingSystem: "ta" },
  gloss: { text: "ACC", writingSystem: "en" },
  headword: { text: "யை", writingSystem: "ta" },
  msa: { kind: "inflectional" },
  identity: { entryId: "e1", formId: "f1", msaId: "m1", quality: "authored" },
};
const reply = (first: unknown) => ({
  status: "ok",
  result: { result: { analyses: [{ surface: "ஞொகி+?யை", morphs: [first, suffix] }] } },
});
const doc = {
  glossLanguage: "en",
  entries: [{ id: "pgl_one", stem: "ஞொகி", gloss: "zzprobe" }],
} as unknown as LexiconDocument;

const morphsOf = (first: unknown, lexicon?: LexiconDocument) => {
  const r = mapFull("ஞொகியை", reply(first));
  if (!r.ok) throw new Error(r.error.message);
  return nameSupplied(r.value, lexicon).analyses[0]?.morphs ?? [];
};

describe("a supplied root in a traced reading", () => {
  it("is a stem named from the roots document, with no FieldWorks entry to link to", () => {
    expect(morphsOf(root, doc)[0]).toMatchObject({
      kind: "stem",
      form: "ஞொகி",
      headword: "ஞொகி",
      gloss: "zzprobe",
      glossWs: "en",
      entryId: "",
      suppliedEntry: "pgl_one",
    });
    expect(morphsOf(root, doc)[1]).toMatchObject({ gloss: "ACC", entryId: "e1" });
  });

  it("keeps the overridden entry as its entry", () => {
    const override = { ...root, identity: { ...root.identity, overridesEntry: "official" } };
    expect(morphsOf(override, doc)[0]).toMatchObject({
      entryId: "official",
      suppliedEntry: "pgl_one",
    });
  });

  it("stays unnamed when the document no longer holds it", () => {
    expect(morphsOf(root)[0]).toMatchObject({ kind: "stem", form: "", suppliedEntry: "pgl_one" });
  });
});
