import type { StemCandidate, StemCandidateWord, WordStems } from "../types.ts";

/** One word a candidate explains, and how it parses with that candidate's stem. */
export type RootWord = StemCandidateWord;

/** A root candidate ready for the Root finder UI: PanGloss's grouped `StemCandidate` plus its row `key`. */
export interface RootCandidate extends StemCandidate {
  /** The grouping key returned by PanGloss (the NFC stem). */
  key: string;
}

const byCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Ranks a stem's classes across all merged chunks using PanGloss's `(firsts, words, best, id)` rule from the
 * accumulated per-word `results`. Only runs for stems appearing in two or more chunks.
 */
function rankMergedClasses(
  stem: string,
  fallback: readonly StemCandidate["classes"][number][],
  results: readonly WordStems[],
): StemCandidate["classes"] {
  const seenWords = new Set<string>();
  const tally = new Map<
    string,
    { sig: StemCandidate["classes"][number]; firsts: number; words: number; best: number }
  >();
  for (const r of results) {
    const wKey = r.word.normalize("NFC");
    if (seenWords.has(wKey)) continue;
    const match = r.choices.find((ch) => ch.stem.normalize("NFC") === stem);
    if (!match) continue;
    seenWords.add(wKey);
    for (const [rank, cls] of match.classes.entries()) {
      const t = tally.get(cls.id) ?? { sig: cls, firsts: 0, words: 0, best: rank };
      t.words++;
      t.best = Math.min(t.best, rank);
      if (rank === 0) t.firsts++;
      tally.set(cls.id, t);
    }
  }
  if (tally.size === 0) return [...fallback];
  return [...tally.values()]
    .sort(
      (a, b) =>
        b.firsts - a.firsts ||
        b.words - a.words ||
        a.best - b.best ||
        byCodeUnits(a.sig.id, b.sig.id),
    )
    .map((t) => t.sig);
}

/**
 * Merges grouped `StemCandidate` batches returned by chunked `stems({ groupByStem: true, wordCounts })` calls.
 * PanGloss already owns NFC normalization, per-word choice grouping, and single-batch ranking; this only combines
 * disjoint chunk replies so the Root finder can keep streaming progress and cancelling between chunks. When `results`
 * is provided, stems appearing in two or more chunks have their `classes` ranked across all merged words.
 */
export function mergeStemCandidates(
  acc: readonly StemCandidate[],
  next: readonly StemCandidate[],
  results?: readonly WordStems[],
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
      const classes =
        entry.merged && results
          ? rankMergedClasses(entry.stem, [...entry.classes.values()], results)
          : [...entry.classes.values()];
      return {
        stem: entry.stem,
        wordCount: words.length,
        tokens: words.reduce((sum, w) => sum + w.count, 0),
        classes,
        info: entry.info,
        ...(entry.properNoun.size > 0 ? { properNoun: [...entry.properNoun] } : {}),
        words,
      };
    })
    .sort(
      (a, b) => b.wordCount - a.wordCount || b.tokens - a.tokens || byCodeUnits(a.stem, b.stem),
    );
}
