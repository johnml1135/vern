import type { StemParse, WordStems } from "../types.ts";
import type { ClassSignature } from "./types.ts";

/** An unknown word with its token count and the choices PanGloss proposed for it. */
export interface WordProposal {
  word: string;
  /** Tokens of the word in the workspace. */
  count: number;
  choices: WordStems["choices"];
}

/** One word a candidate explains, and how it parses with that candidate's stem. */
export interface RootWord {
  word: string;
  count: number;
  parse: StemParse;
}

/** A root candidate: one stem in one class, with every unknown word it explains. */
export interface RootCandidate {
  /** The grouping key (`candidateKey`): NFC stem and class signature id. */
  key: string;
  stem: string;
  class: ClassSignature;
  /** By tokens, most first. */
  words: RootWord[];
  /** Distinct words explained. */
  wordCount: number;
  /** Their total tokens. */
  tokens: number;
}

/** The grouping key across words: (NFC stem, class signature id). PanGloss does no grouping. */
export const candidateKey = (stem: string, classId: string): string =>
  `${stem.normalize("NFC")}\u0000${classId}`;

const byCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Ranked by words explained, then tokens; stem and class id only make the order stable. */
export function compareCandidates(a: RootCandidate, b: RootCandidate): number {
  return (
    b.wordCount - a.wordCount ||
    b.tokens - a.tokens ||
    byCodeUnits(a.stem, b.stem) ||
    byCodeUnits(a.class.id, b.class.id)
  );
}

/**
 * Groups the proposals of many words into root candidates. A word that proposes the same (stem, class) twice
 * (two parses) counts once, with its first parse. Pure: the same proposals give the same ranked rows.
 */
export function groupCandidates(proposals: readonly WordProposal[]): RootCandidate[] {
  const rows = new Map<string, RootCandidate>();
  for (const p of proposals) {
    for (const c of p.choices) {
      const stem = c.stem.normalize("NFC");
      const key = candidateKey(stem, c.class.id);
      let row = rows.get(key);
      if (!row) {
        row = { key, stem, class: c.class, words: [], wordCount: 0, tokens: 0 };
        rows.set(key, row);
      }
      if (row.words.some((w) => w.word === p.word)) continue;
      row.words.push({ word: p.word, count: p.count, parse: c.parse });
      row.wordCount++;
      row.tokens += p.count;
    }
  }
  for (const row of rows.values())
    row.words.sort((a, b) => b.count - a.count || byCodeUnits(a.word, b.word));
  return [...rows.values()].sort(compareCandidates);
}
