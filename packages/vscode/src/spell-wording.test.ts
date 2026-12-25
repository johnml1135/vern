import type { WordAnalysis } from "@vern/engine";
import { statusView } from "@vern/ui/host";
import { describe, expect, it } from "vitest";
import {
  addOtherTitle,
  addStemTitle,
  EDIT_ADDED_TITLE,
  FOR_LINGUISTS,
  jargonIn,
  LINGUIST_TERMS,
  MARKUP_NO_FIX_REASON,
  MARKUP_NO_FIX_TITLE,
  MARKUP_SOME_FIXES_OMITTED_REASON,
  MARKUP_SOME_FIXES_OMITTED_TITLE,
  showDetailsTitle,
  wordIsFineNoFolderTitle,
  wordIsFineTitle,
} from "./spell-wording.ts";

const word = "kitabu";
const titles = {
  addStem: addStemTitle("kitabu", "noun", "kitabu"),
  addStemParses: addStemTitle("kitab", "noun", "kitabu"),
  other: addOtherTitle(word),
  fine: wordIsFineTitle(word, ".pangloss/word-lists.sw.toml"),
  fineNoFolder: wordIsFineNoFolderTitle(word),
  editAdded: EDIT_ADDED_TITLE,
  show: showDetailsTitle(word),
};

const base = { word, signature: "-", analyses: [], grammarId: "g" } as unknown as WordAnalysis;
const chips = (["invalid-shape", "cap", "timeout", "memcap", "no-parse"] as const).map((status) =>
  statusView({ ...base, status } as WordAnalysis),
);
it("says a character, not a letter, on the chip of a word with no letter (#577)", () => {
  const v = statusView({ ...base, word: "987654", status: "invalid-shape" } as WordAnalysis);
  expect(v.label).toBe("has a character this language does not use");
  expect(v.tooltip).toContain("the word has a character this language does not use.");
});
const guessed = statusView({
  ...base,
  status: "ok",
  guessed: true,
  analyses: [{}],
} as unknown as WordAnalysis);
const parsed = statusView({ ...base, status: "ok", analyses: [{}, {}] } as unknown as WordAnalysis);

const usesTerm = (text: string) =>
  LINGUIST_TERMS.filter((t) => new RegExp(`\\b${t}(e?s)?\\b`, "i").test(text));

describe("spell Quick Fix titles for a Writer (#279)", () => {
  it("are these exact titles", () => {
    expect(titles).toMatchInlineSnapshot(`
      {
        "addStem": "Add "kitabu" as a new word: noun (for linguists)",
        "addStemParses": "Add "kitab" as a new word: noun (so "kitabu" is recognized) (for linguists)",
        "editAdded": "Edit the words added to the grammar (for linguists)...",
        "fine": "This word is fine: stop marking "kitabu" (kept in .pangloss/word-lists.sw.toml)",
        "fineNoFolder": "This word is fine: stop marking "kitabu" (needs a folder open)",
        "other": "Add "kitabu" with details (for linguists)...",
        "show": "Show the grammar's reading of "kitabu" (for linguists)",
      }
    `);
  });

  it("jargonIn flags a planted linguist word and allows a marked entry", () => {
    expect(jargonIn('Add "x" as a new stem')).toEqual(["stem"]);
    expect(jargonIn("Show the analysis")).toEqual(["analysis"]);
    expect(jargonIn('Add "x" as a new stem (for linguists)')).toEqual([]);
    expect(Object.values(titles).flatMap(jargonIn)).toEqual([]);
  });

  it("use a linguist term only on an entry marked for linguists", () => {
    for (const t of Object.values(titles)) {
      if (usesTerm(t).length > 0) expect(t).toContain(FOR_LINGUISTS);
    }
    expect(titles.addStem).toContain(FOR_LINGUISTS);
    expect(usesTerm(titles.fine)).toEqual([]);
    expect(usesTerm(titles.fineNoFolder)).toEqual([]);
    expect(jargonIn(MARKUP_NO_FIX_TITLE)).toEqual([]);
    expect(jargonIn(MARKUP_NO_FIX_REASON)).toEqual([]);
    expect(jargonIn(MARKUP_SOME_FIXES_OMITTED_TITLE)).toEqual([]);
    expect(jargonIn(MARKUP_SOME_FIXES_OMITTED_REASON)).toEqual([]);
  });
});

describe("status chips for a Writer (#228)", () => {
  it("are these exact chips and tooltips", () => {
    expect([...chips, guessed, parsed]).toMatchInlineSnapshot(`
      [
        {
          "label": "has a letter this language does not use",
          "tone": "none",
          "tooltip": "Not in the alphabet (invalid-shape): the word has a letter this language does not use. Check the spelling.",
        },
        {
          "label": "too many possible readings; stopped",
          "tone": "warn",
          "tooltip": "Stopped at the reading limit (cap): the grammar found too many ways to read this word. Check the spelling; a linguist can raise the limit.",
        },
        {
          "label": "took too long; stopped",
          "tone": "warn",
          "tooltip": "Timed out (timeout): the grammar took too long on this word. Ask again, or check the spelling.",
        },
        {
          "label": "needed too much memory; stopped",
          "tone": "warn",
          "tooltip": "Stopped at the memory limit (memcap): the grammar needed too much memory for this word. Check the spelling.",
        },
        {
          "label": "not recognized",
          "tone": "none",
          "tooltip": "Unparsed (no-parse): the grammar knows no way to build this word. Check the spelling, or add it with Quick Fix.",
        },
        {
          "label": "guessed (1)",
          "tone": "guessed",
          "tooltip": "Guessed (1): the grammar guessed a new word from its spelling, so it is not in the dictionary. Check it.",
        },
        {
          "label": "parsed (2)",
          "tone": "ok",
          "tooltip": "Parsed (2): the grammar can build this word. The number is how many ways it can read it.",
        },
      ]
    `);
  });

  it("use no linguist term in the chip, and keep the code in the tooltip", () => {
    for (const v of [...chips, guessed, parsed]) expect(usesTerm(v.label)).toEqual([]);
    expect(chips.map((v) => /\(([a-z-]+)\)/.exec(v.tooltip)?.[1])).toEqual([
      "invalid-shape",
      "cap",
      "timeout",
      "memcap",
      "no-parse",
    ]);
  });
});
