/** One word of a per-sentence check result (PanGloss #916: per-word language label). */
export interface SentenceWord {
  /** The language the word was labelled with; meaningful only when `accepted`. */
  readonly language: string;
  /** True when a grammar or dictionary of that language accepts the word. */
  readonly accepted: boolean;
}

/** A per-sentence result, shaped after PanGloss #916 so the wiring is a thin adapter. */
export interface SentenceResult {
  readonly words: readonly SentenceWord[];
}

export type PrimaryLanguage =
  | { readonly kind: "primary"; readonly language: string }
  | {
      readonly kind: "multilingual";
      readonly shares: readonly { readonly language: string; readonly percent: number }[];
    };

export type SentenceLanguage =
  | { readonly assumed: false; readonly language: string }
  | { readonly assumed: true; readonly language: string; readonly label: string }
  | { readonly none: true };

/** Counts accepted words per language; unaccepted words are not counted. */
export function acceptedCounts(sentences: readonly SentenceResult[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const sentence of sentences)
    for (const word of sentence.words)
      if (word.accepted) counts.set(word.language, (counts.get(word.language) ?? 0) + 1);
  return counts;
}

/**
 * Document primary language (PanGloss #916): a language holding at least `threshold` of the
 * accepted words is primary, otherwise the document is multilingual with every language's share.
 * Shares are sorted by count, largest first; ties keep the order of `counts`. No accepted word
 * gives `multilingual` with no shares.
 */
export function primaryLanguage(
  counts: ReadonlyMap<string, number>,
  threshold = 0.9,
): PrimaryLanguage {
  const entries = [...counts].filter(([, n]) => n > 0);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  const sorted = entries.map((e, i) => ({ e, i })).sort((a, b) => b.e[1] - a.e[1] || a.i - b.i);
  const top = sorted[0];
  if (top && top.e[1] / total >= threshold) return { kind: "primary", language: top.e[0] };
  return {
    kind: "multilingual",
    shares: sorted.map(({ e: [language, n] }) => ({ language, percent: (n * 100) / total })),
  };
}

/**
 * The language a sentence is reported in. A sentence with an accepted word takes the language
 * with most accepted words (ties: earlier in `orderedSet`). One with none is "(assumed)
 * <primary>" (O25, #916): the document's primary language, or, when the document is
 * multilingual, the first language of the ordered set. With neither, `{ none: true }` and no label.
 * `percent` is not rounded; callers round where they display it.
 */
export function assumedPrimary(
  sentence: SentenceResult,
  primary: PrimaryLanguage,
  orderedSet: readonly string[],
): SentenceLanguage {
  const counts = acceptedCounts([sentence]);
  if (counts.size > 0) {
    const rank = (l: string) => {
      const i = orderedSet.indexOf(l);
      return i < 0 ? orderedSet.length : i;
    };
    const [language] = [...counts].sort((a, b) => b[1] - a[1] || rank(a[0]) - rank(b[0]))[0] ?? [];
    if (language !== undefined) return { assumed: false, language };
  }
  const language = primary.kind === "primary" ? primary.language : orderedSet[0];
  if (language === undefined) return { none: true };
  return { assumed: true, language, label: `(assumed) ${language}` };
}
