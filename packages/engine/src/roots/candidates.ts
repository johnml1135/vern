import type { StemCandidate, StemCandidateWord } from "../types.ts";

/** One word a candidate explains, and how it parses with that candidate's stem. */
export type RootWord = StemCandidateWord;

/** A root candidate ready for the Root finder UI: PanGloss's grouped `StemCandidate` plus its row `key`. */
export interface RootCandidate extends StemCandidate {
  /** The grouping key returned by PanGloss (the NFC stem). */
  key: string;
}

const byCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Merges grouped `StemCandidate` batches returned by chunked `stems({ groupByStem: true, wordCounts })` calls.
 * PanGloss already owns NFC normalization, per-word choice grouping, and single-batch ranking; this only combines
 * disjoint chunk replies so the Root finder can keep streaming progress and cancelling between chunks.
 */
export function mergeStemCandidates(
  acc: readonly StemCandidate[],
  next: readonly StemCandidate[],
): StemCandidate[] {
  if (acc.length === 0) return [...next];
  if (next.length === 0) return [...acc];

  const byStem = new Map<
    string,
    {
      stem: string;
      classes: Map<string, StemCandidate["classes"][number]>;
      info: Record<string, StemCandidate["info"][string]>;
      properNoun: Set<string>;
      words: Map<string, StemCandidateWord>;
      merged: boolean;
    }
  >();

  const add = (list: readonly StemCandidate[]) => {
    for (const c of list) {
      let entry = byStem.get(c.stem);
      if (!entry) {
        entry = {
          stem: c.stem,
          classes: new Map(),
          info: {},
          properNoun: new Set(),
          words: new Map(),
          merged: false,
        };
        byStem.set(c.stem, entry);
      } else {
        entry.merged = true;
      }
      for (const cls of c.classes) {
        if (!entry.classes.has(cls.id)) entry.classes.set(cls.id, cls);
      }
      Object.assign(entry.info, c.info);
      for (const id of c.properNoun ?? []) entry.properNoun.add(id);
      for (const w of c.words) {
        if (!entry.words.has(w.word)) entry.words.set(w.word, w);
      }
    }
  };

  add(acc);
  add(next);

  return [...byStem.values()]
    .map((entry): StemCandidate => {
      const words = [...entry.words.values()];
      if (entry.merged) {
        words.sort((a, b) => b.count - a.count || byCodeUnits(a.word, b.word));
      }
      return {
        stem: entry.stem,
        wordCount: words.length,
        tokens: words.reduce((sum, w) => sum + w.count, 0),
        classes: [...entry.classes.values()],
        info: entry.info,
        ...(entry.properNoun.size > 0 ? { properNoun: [...entry.properNoun] } : {}),
        words,
      };
    })
    .sort(
      (a, b) => b.wordCount - a.wordCount || b.tokens - a.tokens || byCodeUnits(a.stem, b.stem),
    );
}
