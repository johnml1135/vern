import type { Morph, WordAnalysis } from "@vern/engine";

const morph = (m: Partial<Morph> & Pick<Morph, "form" | "gloss">): Morph => ({
  formWs: "x",
  headword: m.form,
  glossWs: "en",
  kind: "stem",
  guessed: false,
  entryId: "",
  formId: "",
  msaId: "",
  ...m,
});

export const sampleAnalysis: WordAnalysis = {
  word: "bakhanhun",
  detail: "full",
  status: "ok",
  analyses: [
    {
      id: "analysis-0",
      index: 0,
      surface: "ba+khan+hun",
      guessed: true,
      morphs: [
        morph({ form: "ba-", gloss: "PL", category: { abbr: "pfx", name: "Prefix", id: "" } }),
        morph({ form: "khan", gloss: "house", category: { abbr: "n", name: "Noun", id: "" } }),
        morph({
          form: "-hun",
          gloss: "LOC",
          category: { abbr: "sfx", name: "Suffix", id: "" },
          kind: "inflectional",
          guessed: true,
        }),
      ],
    },
  ],
  capped: false,
  guessed: true,
  workSteps: 0,
  elapsedMs: 0,
};
