import type { MorphemeDisplayInfo, StemParse, WordStems } from "../types.ts";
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
  morphemeInfo?: Readonly<Record<string, MorphemeDisplayInfo>>;
}

/** A root candidate: one stem, with the classes that fit it and every unknown word it explains. */
export interface RootCandidate {
  /** The grouping key (`candidateKey`): the NFC stem. */
  key: string;
  stem: string;
  /**
   * The classes PanGloss ranked for the stem, best first, across the words it explains: the class most words list
   * first (their best, `classes[0]`, counts first), then by best rank, then by id. Never empty; the first is the
   * class a plain accept writes.
   */
  classes: ClassSignature[];
  /** By tokens, most first. */
  words: RootWord[];
  /** Distinct words explained. */
  wordCount: number;
  /** Their total tokens. */
  tokens: number;
}

/** The grouping key across words: the NFC stem. PanGloss does no grouping across words. */
export const candidateKey = (stem: string): string => stem.normalize("NFC");

const byCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Ranked by words explained, then tokens; the stem only makes the order stable. */
export function compareCandidates(a: RootCandidate, b: RootCandidate): number {
  return b.wordCount - a.wordCount || b.tokens - a.tokens || byCodeUnits(a.stem, b.stem);
}

/** How the classes of one stem were ranked by the words that offered it. */
interface ClassTally {
  signature: ClassSignature;
  /** Words that listed it first. */
  firsts: number;
  /** Words that listed it at all. */
  words: number;
  /** The best (lowest) rank any word gave it. */
  best: number;
}

/**
 * Groups the proposals of many words into root candidates, one per stem. A word that proposes the same stem twice
 * (two parses) counts once, with its first parse. Pure: the same proposals give the same ranked rows.
 */
export function groupCandidates(proposals: readonly WordProposal[]): RootCandidate[] {
  const rows = new Map<string, RootCandidate>();
  const tallies = new Map<string, Map<string, ClassTally>>();
  for (const p of proposals) {
    for (const c of p.choices) {
      const key = candidateKey(c.stem);
      let row = rows.get(key);
      if (!row) {
        row = { key, stem: key, classes: [], words: [], wordCount: 0, tokens: 0 };
        rows.set(key, row);
        tallies.set(key, new Map());
      }
      if (row.words.some((w) => w.word === p.word)) continue;
      row.words.push({
        word: p.word,
        count: p.count,
        parse: c.parse,
        ...(c.morphemeInfo !== undefined ? { morphemeInfo: c.morphemeInfo } : {}),
      });
      row.wordCount++;
      row.tokens += p.count;
      const tally = tallies.get(key) as Map<string, ClassTally>;
      for (const [rank, cls] of c.classes.entries()) {
        const t = tally.get(cls.id) ?? { signature: cls, firsts: 0, words: 0, best: rank };
        t.words++;
        t.best = Math.min(t.best, rank);
        if (rank === 0) t.firsts++;
        tally.set(cls.id, t);
      }
    }
  }
  for (const row of rows.values()) {
    row.words.sort((a, b) => b.count - a.count || byCodeUnits(a.word, b.word));
    row.classes = [...(tallies.get(row.key) as Map<string, ClassTally>).values()]
      .sort(
        (a, b) =>
          b.firsts - a.firsts ||
          b.words - a.words ||
          a.best - b.best ||
          byCodeUnits(a.signature.id, b.signature.id),
      )
      .map((t) => t.signature);
  }
  return [...rows.values()].sort(compareCandidates);
}
