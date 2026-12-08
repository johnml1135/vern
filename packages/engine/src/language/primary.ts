/** O30: one language at or above this share of accepted words is primary. */
export const PRIMARY_SHARE = 0.9;

export interface LanguageShare {
  readonly language: string;
  readonly words: number;
  /** 0..1 */
  readonly share: number;
}

export type DocumentLanguage =
  | {
      readonly kind: "primary";
      readonly language: string;
      readonly assumed: boolean;
      readonly shares: readonly LanguageShare[];
    }
  | {
      readonly kind: "multilingual";
      readonly assumed: false;
      readonly shares: readonly LanguageShare[];
    };

/**
 * Primary language from accepted-word counts per language. Counts are the input because check
 * results do not exist yet (#911). Shares sort by count, then by input order (the declared order).
 * With no accepted words the result is `assumedPrimary` with `assumed: true` (O25), so the UI can
 * show "(assumed) <language>".
 */
export function documentLanguage(
  counts: ReadonlyMap<string, number> | Readonly<Record<string, number>>,
  assumedPrimary: string,
): DocumentLanguage {
  const entries = (counts instanceof Map ? [...counts] : Object.entries(counts)).filter(
    ([, n]) => Number.isFinite(n) && n > 0,
  );
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  if (total === 0) return { kind: "primary", language: assumedPrimary, assumed: true, shares: [] };
  const shares = entries
    .map(([language, words], i) => ({ language, words, share: words / total, i }))
    .sort((a, b) => b.words - a.words || a.i - b.i)
    .map(({ language, words, share }) => ({ language, words, share }));
  const top = shares[0];
  // Integer compare so exactly 90% is not lost to float error.
  if (top && top.words * 100 >= total * (PRIMARY_SHARE * 100)) {
    return { kind: "primary", language: top.language, assumed: false, shares };
  }
  return { kind: "multilingual", assumed: false, shares };
}
