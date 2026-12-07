import type { WordAnalysis } from "@vern/engine";
import type { Entry, WsInfo } from "@vern/fieldworks/types";
import type { PanelState } from "./protocol.ts";

// Real-shaped sample data. `membaca`, `waefrathi` and `xqzvk` are mapped from the recorded
// Indonesian transcript, `membacanya` (two analyses) and `capword` from the hand-written states
// transcript, and the two Indonesian entries are read from the Indonesian copy with ProjectIndex.
// The guessed word and the Arabic sample are derived by hand: no recording has either.

export const indonesianWs: WsInfo[] = [
  {
    id: "id",
    kind: "vern",
    rtl: false,
    fontFamily: "Charis",
    isDefault: true,
    ldml: "project",
  },
  {
    id: "en",
    kind: "analysis",
    rtl: false,
    isDefault: true,
    ldml: "project",
  },
];

export const sampleEntries: Entry[] = [
  {
    id: "c0ea3a41-9c3c-4927-a464-82f99e378e8e",
    headword: {
      id: "meN-",
    },
    citationForm: {
      id: "meN",
    },
    lexemeForm: {
      id: "meⁿ",
    },
    morphType: {
      en: "prefix",
      es: "prefijo",
      fr: "préfixe",
    },
    allomorphs: [
      {
        id: "fbdc75b4-f8c3-4a0c-b5ed-9e474f2a40dc",
        form: {
          id: "meⁿ",
        },
        morphType: {
          en: "prefix",
          es: "prefijo",
          fr: "préfixe",
        },
        markers: {
          postfix: "-",
        },
      },
    ],
    senses: [
      {
        id: "ddcc6b9c-ab8d-4863-af78-a406504bc04d",
        gloss: {
          en: "AV",
        },
        definition: {
          en: "Actor Voice (transitive verbs)",
        },
        posAbbr: {
          en: "v",
        },
        posName: {
          en: "Verb",
        },
        msaId: "ed253a2a-103c-4871-b479-383909ce16bb",
      },
    ],
    entryRefs: [],
  },
  {
    id: "22821834-bee9-4902-a6bc-8507ab88dfc4",
    headword: {
      id: "baca",
    },
    lexemeForm: {
      id: "baca",
    },
    morphType: {
      en: "stem",
      es: "tema",
      fr: "radical",
    },
    allomorphs: [
      {
        id: "02a46c84-ffcb-4fe7-b9f3-44028b35f83d",
        form: {
          id: "baca",
        },
        morphType: {
          en: "stem",
          es: "tema",
          fr: "radical",
        },
      },
    ],
    senses: [
      {
        id: "0548de14-5540-4c07-b478-5e3847427b52",
        gloss: {
          en: "read",
        },
        posAbbr: {
          en: "v",
        },
        posName: {
          en: "Verb",
        },
        msaId: "bc49ba56-50ab-4a23-b1dd-169ffc770735",
      },
    ],
    entryRefs: [],
  },
];

export const membaca: WordAnalysis = {
  word: "membaca",
  detail: "full",
  status: "ok",
  analyses: [
    {
      id: "analysis-0",
      index: 0,
      surface: "mem+?baca",
      morphs: [
        {
          form: "meⁿ",
          formWs: "id",
          headword: "meN",
          gloss: "AV",
          glossWs: "en",
          category: {
            abbr: "v",
            name: "Verb",
            id: "1f632395-1a1d-4877-bc99-a2eda46a460b",
          },
          kind: "inflectional",
          guessed: false,
          entryId: "c0ea3a41-9c3c-4927-a464-82f99e378e8e",
          formId: "fbdc75b4-f8c3-4a0c-b5ed-9e474f2a40dc",
          msaId: "ed253a2a-103c-4871-b479-383909ce16bb",
          senseId: "ddcc6b9c-ab8d-4863-af78-a406504bc04d",
        },
        {
          form: "baca",
          formWs: "id",
          headword: "baca",
          gloss: "read",
          glossWs: "en",
          category: {
            abbr: "v",
            name: "Verb",
            id: "1f632395-1a1d-4877-bc99-a2eda46a460b",
          },
          kind: "stem",
          guessed: false,
          entryId: "22821834-bee9-4902-a6bc-8507ab88dfc4",
          formId: "02a46c84-ffcb-4fe7-b9f3-44028b35f83d",
          msaId: "bc49ba56-50ab-4a23-b1dd-169ffc770735",
          senseId: "0548de14-5540-4c07-b478-5e3847427b52",
        },
      ],
      guessed: false,
    },
  ],
  signature: "+|mem+?baca",
  capped: false,
  guessed: false,
  workSteps: 2707,
  elapsedMs: 1,
};

/** Two analyses (the engine returned both). */
export const membacanya: WordAnalysis = {
  word: "membacanya",
  detail: "full",
  status: "ok",
  analyses: [
    {
      id: "analysis-0",
      index: 0,
      surface: "mem+?baca",
      morphs: [
        {
          form: "meⁿ",
          formWs: "id",
          headword: "meN",
          gloss: "AV",
          glossWs: "en",
          category: {
            abbr: "v",
            name: "Verb",
            id: "1f632395-1a1d-4877-bc99-a2eda46a460b",
          },
          kind: "inflectional",
          guessed: false,
          entryId: "c0ea3a41-9c3c-4927-a464-82f99e378e8e",
          formId: "fbdc75b4-f8c3-4a0c-b5ed-9e474f2a40dc",
          msaId: "ed253a2a-103c-4871-b479-383909ce16bb",
          senseId: "ddcc6b9c-ab8d-4863-af78-a406504bc04d",
        },
        {
          form: "baca",
          formWs: "id",
          headword: "baca",
          gloss: "read",
          glossWs: "en",
          category: {
            abbr: "v",
            name: "Verb",
            id: "1f632395-1a1d-4877-bc99-a2eda46a460b",
          },
          kind: "stem",
          guessed: false,
          entryId: "22821834-bee9-4902-a6bc-8507ab88dfc4",
          formId: "02a46c84-ffcb-4fe7-b9f3-44028b35f83d",
          msaId: "bc49ba56-50ab-4a23-b1dd-169ffc770735",
          senseId: "0548de14-5540-4c07-b478-5e3847427b52",
        },
      ],
      guessed: false,
    },
    {
      id: "analysis-1",
      index: 1,
      surface: "mem+?baca",
      morphs: [
        {
          form: "meⁿ",
          formWs: "id",
          headword: "meN",
          gloss: "AV2",
          glossWs: "en",
          category: {
            abbr: "v",
            name: "Verb",
            id: "1f632395-1a1d-4877-bc99-a2eda46a460b",
          },
          kind: "inflectional",
          guessed: false,
          entryId: "c0ea3a41-9c3c-4927-a464-82f99e378e8e",
          formId: "fbdc75b4-f8c3-4a0c-b5ed-9e474f2a40dc",
          msaId: "ed253a2a-103c-4871-b479-383909ce16bb",
          senseId: "ddcc6b9c-ab8d-4863-af78-a406504bc04d",
        },
        {
          form: "baca",
          formWs: "id",
          headword: "baca",
          gloss: "read",
          glossWs: "en",
          category: {
            abbr: "v",
            name: "Verb",
            id: "1f632395-1a1d-4877-bc99-a2eda46a460b",
          },
          kind: "stem",
          guessed: false,
          entryId: "22821834-bee9-4902-a6bc-8507ab88dfc4",
          formId: "02a46c84-ffcb-4fe7-b9f3-44028b35f83d",
          msaId: "bc49ba56-50ab-4a23-b1dd-169ffc770735",
          senseId: "0548de14-5540-4c07-b478-5e3847427b52",
        },
      ],
      guessed: false,
    },
  ],
  signature: "+|mem+?baca",
  capped: false,
  guessed: false,
  workSteps: 2707,
  elapsedMs: 1,
};

export const waefrathi: WordAnalysis = {
  word: "waefrathi",
  detail: "full",
  status: "no-parse",
  analyses: [],
  signature: "-",
  capped: false,
  guessed: false,
  workSteps: 5176,
  elapsedMs: 1,
};

export const xqzvk: WordAnalysis = {
  word: "xqzvk",
  detail: "full",
  status: "invalid-shape",
  analyses: [],
  signature: "-",
  capped: false,
  guessed: false,
  workSteps: 5,
  elapsedMs: 0,
};

export const capword: WordAnalysis = {
  word: "capword",
  detail: "full",
  status: "cap",
  analyses: [
    {
      id: "analysis-0",
      index: 0,
      surface: "mem+?baca",
      morphs: [
        {
          form: "meⁿ",
          formWs: "id",
          headword: "meN",
          gloss: "AV",
          glossWs: "en",
          category: {
            abbr: "v",
            name: "Verb",
            id: "1f632395-1a1d-4877-bc99-a2eda46a460b",
          },
          kind: "inflectional",
          guessed: false,
          entryId: "c0ea3a41-9c3c-4927-a464-82f99e378e8e",
          formId: "fbdc75b4-f8c3-4a0c-b5ed-9e474f2a40dc",
          msaId: "ed253a2a-103c-4871-b479-383909ce16bb",
          senseId: "ddcc6b9c-ab8d-4863-af78-a406504bc04d",
        },
        {
          form: "baca",
          formWs: "id",
          headword: "baca",
          gloss: "read",
          glossWs: "en",
          category: {
            abbr: "v",
            name: "Verb",
            id: "1f632395-1a1d-4877-bc99-a2eda46a460b",
          },
          kind: "stem",
          guessed: false,
          entryId: "22821834-bee9-4902-a6bc-8507ab88dfc4",
          formId: "02a46c84-ffcb-4fe7-b9f3-44028b35f83d",
          msaId: "bc49ba56-50ab-4a23-b1dd-169ffc770735",
          senseId: "0548de14-5540-4c07-b478-5e3847427b52",
        },
      ],
      guessed: false,
    },
  ],
  signature: "+|mem+?baca",
  capped: true,
  guessed: false,
  workSteps: 2707,
  elapsedMs: 1,
};

/** Derived from `membaca`: the root is guessed (marked by hand). */
export const membacaz: WordAnalysis = {
  word: "membacaz",
  detail: "full",
  status: "ok",
  analyses: [
    {
      id: "analysis-0",
      index: 0,
      surface: "mem+?bacaz",
      morphs: [
        {
          form: "meⁿ",
          formWs: "id",
          headword: "meN",
          gloss: "AV",
          glossWs: "en",
          category: {
            abbr: "v",
            name: "Verb",
            id: "1f632395-1a1d-4877-bc99-a2eda46a460b",
          },
          kind: "inflectional",
          guessed: false,
          entryId: "c0ea3a41-9c3c-4927-a464-82f99e378e8e",
          formId: "fbdc75b4-f8c3-4a0c-b5ed-9e474f2a40dc",
          msaId: "ed253a2a-103c-4871-b479-383909ce16bb",
          senseId: "ddcc6b9c-ab8d-4863-af78-a406504bc04d",
        },
        {
          form: "bacaz",
          formWs: "id",
          headword: "bacaz",
          gloss: "",
          glossWs: "en",
          category: {
            abbr: "v",
            name: "Verb",
            id: "1f632395-1a1d-4877-bc99-a2eda46a460b",
          },
          kind: "stem",
          guessed: true,
          entryId: "",
          formId: "",
          msaId: "",
        },
      ],
      guessed: true,
    },
  ],
  signature: "+|mem+?baca",
  capped: false,
  guessed: true,
  workSteps: 2707,
  elapsedMs: 1,
};

/** Hand-written right-to-left sample: kitab-hum, "their book", with a marker on the suffix. */
export const arabicWs: WsInfo[] = [
  {
    id: "ar",
    kind: "vern",
    rtl: true,
    fontFamily: "Scheherazade New",
    isDefault: true,
    ldml: "none",
  },
  { id: "en", kind: "analysis", rtl: false, isDefault: true, ldml: "none" },
];

export const arabicWord: WordAnalysis = {
  word: "\u0643\u062a\u0627\u0628\u0647\u0645",
  detail: "full",
  status: "ok",
  analyses: [
    {
      id: "analysis-0",
      index: 0,
      surface: "\u0643\u062a\u0627\u0628+\u0647\u0645",
      guessed: false,
      morphs: [
        {
          form: "\u0643\u062a\u0627\u0628",
          formWs: "ar",
          headword: "\u0643\u062a\u0627\u0628",
          gloss: "book",
          glossWs: "en",
          category: { abbr: "n", name: "Noun", id: "pos-n" },
          kind: "stem",
          guessed: false,
          entryId: "ar-entry-1",
          formId: "ar-form-1",
          msaId: "ar-msa-1",
          senseId: "ar-sense-1",
        },
        {
          form: "-\u0647\u0645",
          formWs: "ar",
          headword: "-\u0647\u0645",
          gloss: "3PL.POSS",
          glossWs: "en",
          category: { abbr: "sfx", name: "Suffix", id: "pos-sfx" },
          kind: "inflectional",
          slot: { id: "slot-1", name: "Possessor", optional: true },
          guessed: false,
          entryId: "ar-entry-2",
          formId: "ar-form-2",
          msaId: "ar-msa-2",
        },
      ],
    },
  ],
  capped: false,
  guessed: false,
  workSteps: 0,
  elapsedMs: 0,
};

export const arabicEntries: Entry[] = [
  {
    id: "ar-entry-2",
    headword: { ar: "-\u0647\u0645" },
    lexemeForm: { ar: "\u0647\u0645" },
    morphType: { en: "suffix" },
    allomorphs: [
      {
        id: "ar-form-2",
        form: { ar: "\u0647\u0645" },
        morphType: { en: "suffix" },
        markers: { prefix: "-" },
      },
    ],
    senses: [
      {
        id: "ar-sense-2",
        gloss: { en: "3PL.POSS" },
        definition: { en: "Their (third person plural possessor)" },
        posAbbr: { en: "sfx" },
        msaId: "ar-msa-2",
      },
    ],
    entryRefs: [],
  },
];

/** The Indonesian analyses the harness cycles through. */
export const sampleWords: WordAnalysis[] = [
  membacanya,
  membaca,
  waefrathi,
  xqzvk,
  membacaz,
  capword,
];

export const sampleState: PanelState = {
  project: "Motif-J5-Indonesian",
  ws: indonesianWs,
  analysis: membacanya,
};

export const arabicState: PanelState = {
  project: "Arabic-sample",
  ws: arabicWs,
  analysis: arabicWord,
};

export const selectionState: PanelState = {
  project: "Motif-J5-Indonesian",
  ws: indonesianWs,
  analysis: membaca,
  selection: {
    mode: "full",
    done: 4,
    total: 6,
    items: sampleWords.slice(0, 4).map((analysis) => ({ word: analysis.word, analysis })),
  },
};

/** A whole document: plain parses only (L1), so no readings, just status and signature. */
export const documentState: PanelState = {
  project: "Motif-J5-Indonesian",
  ws: indonesianWs,
  selection: {
    mode: "light",
    scope: "document",
    done: 4,
    total: 4,
    items: sampleWords.slice(0, 4).map((a) => ({
      word: a.word,
      analysis: {
        ...a,
        detail: "light",
        analyses: [],
        signature: a.status === "ok" ? "+|x+?y" : "-",
      },
    })),
  },
};
