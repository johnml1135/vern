// What the Analysis panel is told of an Added stem (vern#710).
import type { LexiconDocument, WordAnalysis } from "@vern/engine";
import { describe, expect, it } from "vitest";
import { addedStemCards } from "./added-stems.ts";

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
