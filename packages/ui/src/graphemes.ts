const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * `[start, end)` moved outward to extended grapheme cluster boundaries, so a highlight never cuts a base
 * letter from its vowel sign or mark (a Tamil பா is one unit; marking only ா shows a dotted circle).
 * Offsets are UTF-16 code units, clamped to the text.
 */
export function snapToGraphemes(text: string, start: number, end: number): [number, number] {
  const lo = Math.max(0, Math.min(start, text.length));
  const hi = Math.max(lo, Math.min(end, text.length));
  let from = lo;
  let to = hi;
  for (const { index, segment } of segmenter.segment(text)) {
    const next = index + segment.length;
    if (index <= lo && lo < next) from = index;
    if (index < hi && hi <= next) to = next;
  }
  return [from, to];
}

/** The first place `needle` (already lower-case) is in `word`, case-insensitively, snapped to clusters. */
export function markRange(word: string, needle: string): [number, number] | undefined {
  if (needle === "") return undefined;
  const at = word.toLowerCase().indexOf(needle);
  return at < 0 ? undefined : snapToGraphemes(word, at, at + needle.length);
}
