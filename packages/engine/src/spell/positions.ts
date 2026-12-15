/**
 * PanGloss counts the letters of a wrong-script verdict in CODE POINTS from 0 in the word exactly as sent (serve-protocol.md,
 * "Wrong-script letters": an NFD word counts its marks). An editor counts UTF-16 code units. This is the one place that
 * maps one to the other (editor text and positions are plumbing, ADR 0002).
 */

/**
 * The UTF-16 range `[start, end)` inside `word` of the letter PanGloss named at code point `at`. Undefined when `at` is
 * not inside the word or the text there is not `letter` (a reply that does not fit the word is not drawn rather than
 * drawn on the wrong letters). A combining mark after the letter is not part of the range: PanGloss counts it as its own
 * code point, and a precomposed letter is one code point.
 */
export function utf16Range(
  word: string,
  at: number,
  letter: string,
): { start: number; end: number } | undefined {
  if (!Number.isInteger(at) || at < 0 || letter === "") return undefined;
  let units = 0;
  let n = 0;
  for (const c of word) {
    if (n === at) {
      return word.startsWith(letter, units)
        ? { start: units, end: units + letter.length }
        : undefined;
    }
    units += c.length;
    n++;
  }
  return undefined;
}
