import type { Extraction } from "@vern/extract";
import { applyDetection, type Detection } from "./detect.ts";
import { type LanguageSource, type LanguageSources, resolveSpanLanguages } from "./resolve.ts";

/** Where a span's language came from: the declared sources of `resolveSpanLanguages`, or a detection (O25). */
export type LensSource = LanguageSource | "detection";

/** One span's language for the lens: the first of its ordered set (O24), with the raw range it covers. */
export interface LensSpan {
  /** Raw range `[start, end)` in the file. */
  readonly start: number;
  readonly end: number;
  /** Letters and numbers of the decoded text in grapheme clusters, the weight of the span in a share (`wordCharacters`). */
  readonly chars: number;
  readonly language: string;
  readonly source: LensSource;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * The one unit of a language share: extended grapheme clusters that hold a letter or a number. Whitespace
 * and punctuation do not count; a base letter with its combining marks or a vowel sign is one unit, so a
 * script written with marks is neither undercounted nor counted twice. Order does not matter, so
 * right-to-left needs nothing.
 */
export function wordCharacters(text: string): number {
  let n = 0;
  for (const { segment } of graphemes.segment(text)) if (/[\p{L}\p{N}]/u.test(segment)) n++;
  return n;
}

/**
 * The language of every span of an extraction. `detect` is the sentence-detection seam (PanGloss #916):
 * absent until a PanGloss answers it, in which case no span is ever "detection".
 */
export function lensSpans(
  extraction: Pick<Extraction, "spans">,
  sources: LanguageSources,
  detect?: (text: string, languages: readonly string[]) => Detection,
): LensSpan[] {
  return extraction.spans.flatMap((span) => {
    const declared = resolveSpanLanguages(span, sources);
    // Text no source gives a language (an fwmd file's unmarked text) is not part of the breakdown.
    if (declared.languages.length === 0) return [];
    const detection = detect?.(span.text, declared.languages);
    const resolved = detection ? applyDetection(declared, detection) : declared;
    const detected = resolved !== declared;
    return [
      {
        start: span.raw[0],
        end: span.raw[1],
        chars: wordCharacters(span.text),
        language: resolved.languages[0] as string,
        source: detected ? "detection" : resolved.source,
      } satisfies LensSpan,
    ];
  });
}

/** How a source reads in a hover and the breakdown. `default` is a guess, so it says so (O25). */
export function sourceLabel(source: LensSource): string {
  switch (source) {
    case "none":
      return "no language";
    case "markup":
      return "markup";
    case "file":
      return "file setting";
    case "folder":
      return "folder setting";
    case "config":
      return "project setting";
    case "detection":
      return "detection";
    case "default":
      return "(assumed) primary";
  }
}

export interface LanguageShare {
  readonly language: string;
  readonly chars: number;
  readonly spans: number;
  /** 0..1 of all characters. */
  readonly share: number;
}

export interface LanguageBreakdown {
  /** The language with the most characters; absent when there is no text. */
  readonly primary?: string;
  /** No language reaches `PRIMARY_MIN_SHARE`. */
  readonly multilingual: boolean;
  /** Largest first; equal shares in language order. */
  readonly shares: readonly LanguageShare[];
}

/** A language is the document's primary one when it holds at least this share; none does, and it is multilingual. The one rule for vern. */
export const PRIMARY_MIN_SHARE = 0.9;

export function languageBreakdown(spans: readonly LensSpan[]): LanguageBreakdown {
  return new BreakdownTally().add(spans).result();
}

/**
 * `languageBreakdown` of the spans added so far, a slice at a time: a 5 MB `.fw.md` file has 140,000 spans, and adding them in
 * one go holds the extension host (#442). The result is the same however the spans are cut into slices.
 */
export class BreakdownTally {
  readonly #by = new Map<string, { chars: number; spans: number }>();
  #total = 0;

  add(spans: readonly LensSpan[]): this {
    for (const s of spans) this.#addUnits(s.language, s.chars, 1);
    return this;
  }

  /** An accepted count (the same tally fed by words, not spans). */
  #addUnits(language: string, chars: number, units: number): void {
    const e = this.#by.get(language) ?? { chars: 0, spans: 0 };
    e.chars += chars;
    e.spans += units;
    this.#by.set(language, e);
    this.#total += chars;
  }

  result(): LanguageBreakdown {
    return breakdownOfTotals(this.#by, this.#total);
  }
}

/** Accepted word characters of one language, with how many word occurrences they came from. */
export interface AcceptedCount {
  readonly language: string;
  readonly chars: number;
  readonly words: number;
}

/**
 * The share over accepted words (O30): the same rule as `languageBreakdown`, fed by the languages the check
 * answered for the words it accepted. A word counts for the language that decided it (O24: the first of the
 * order that accepts it). `spans` of each share is the number of accepted words.
 */
export function acceptedBreakdown(counts: Iterable<AcceptedCount>): LanguageBreakdown {
  return breakdownOf(
    [...counts].map((c) => ({ language: c.language, chars: c.chars, units: c.words })),
  );
}

function breakdownOf(
  entries: readonly { language: string; chars: number; units: number }[],
): LanguageBreakdown {
  const by = new Map<string, { chars: number; spans: number }>();
  let total = 0;
  for (const s of entries) {
    const e = by.get(s.language) ?? { chars: 0, spans: 0 };
    e.chars += s.chars;
    e.spans += s.units;
    by.set(s.language, e);
    total += s.chars;
  }
  return breakdownOfTotals(by, total);
}

function breakdownOfTotals(
  by: ReadonlyMap<string, { chars: number; spans: number }>,
  total: number,
): LanguageBreakdown {
  const shares = [...by]
    .map(([language, e]) => ({
      language,
      chars: e.chars,
      spans: e.spans,
      share: total === 0 ? 0 : e.chars / total,
    }))
    .sort((a, b) => b.chars - a.chars || a.language.localeCompare(b.language));
  const [first] = shares;
  if (!first || total === 0) return { multilingual: false, shares: [] };
  return {
    primary: first.language,
    multilingual: first.share < PRIMARY_MIN_SHARE,
    shares,
  };
}
