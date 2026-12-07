import type { WordAnalysis } from "@vern/engine";

export const sampleAnalysis: WordAnalysis = {
  word: "bakhanhun",
  readings: [
    {
      morphs: [
        { form: "ba-", gloss: "PL", category: "pfx", guessed: false },
        { form: "khan", gloss: "house", category: "n", guessed: false },
        { form: "-hun", gloss: "LOC", category: "sfx", inflectionType: "case", guessed: true },
      ],
    },
  ],
};
