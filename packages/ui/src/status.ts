import type { WordAnalysis } from "@vern/engine";

export type StatusTone = "ok" | "guessed" | "none" | "warn";

export interface StatusView {
  /** Plain words for a Writer: what happened and, where it helps, what to do next. */
  label: string;
  tone: StatusTone;
  /** The hover text of the chip: the label's meaning, the next step and the technical status code. */
  tooltip: string;
}

/** What to call a sign of `word`: a number has no letter to get wrong (#577). */
export const signNoun = (word: string): "letter" | "character" =>
  /\p{L}/u.test(word) ? "letter" : "character";

/** The status chip for a word (analysis.md, Views): parsed (n), unparsed, guessed, and so on. */
export function statusView(a: WordAnalysis): StatusView {
  switch (a.status) {
    case "invalid-shape": {
      const noun = signNoun(a.word);
      return {
        label: `has a ${noun} this language does not use`,
        tone: "none",
        tooltip: `Not in the alphabet (invalid-shape): the word has a ${noun} this language does not use. Check the spelling.`,
      };
    }
    case "cap":
      return {
        label: "too many possible readings; stopped",
        tone: "warn",
        tooltip:
          "Stopped at the reading limit (cap): the grammar found too many ways to read this word. Check the spelling; a linguist can raise the limit.",
      };
    case "timeout":
      return {
        label: "took too long; stopped",
        tone: "warn",
        tooltip:
          "Timed out (timeout): the grammar took too long on this word. Ask again, or check the spelling.",
      };
    case "memcap":
      return {
        label: "needed too much memory; stopped",
        tone: "warn",
        tooltip:
          "Stopped at the memory limit (memcap): the grammar needed too much memory for this word. Check the spelling.",
      };
    case "no-parse":
      return {
        label: "not recognized",
        tone: "none",
        tooltip:
          "Unparsed (no-parse): the grammar knows no way to build this word. Check the spelling, or add it with Quick Fix.",
      };
    case "ok": {
      const n = a.analyses.length;
      const count = n > 0 ? ` (${n})` : "";
      if (a.guessed)
        return {
          label: `guessed${count}`,
          tone: "guessed",
          tooltip: `Guessed${count}: the grammar guessed a new word from its spelling, so it is not in the dictionary. Check it.`,
        };
      return {
        label: `parsed${count}`,
        tone: "ok",
        tooltip: `Parsed${count}: the grammar can build this word. The number is how many ways it can read it.`,
      };
    }
  }
}
