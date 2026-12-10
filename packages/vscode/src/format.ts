import type { LanguageShare } from "@vern/engine";

/** "1 word", "2 words": the count with its noun, pluralised. */
export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

/** A language's share as a whole percent; anything that rounds up from 99.5% shows 100%. */
export const percent = (s: LanguageShare): string =>
  `${s.share >= 0.995 ? 100 : Math.round(s.share * 100)}%`;
