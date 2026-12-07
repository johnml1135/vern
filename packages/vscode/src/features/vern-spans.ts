/**
 * Which part of a document counts as vernacular text.
 *
 * TODO(#20): language per span. Until that lands, a plaintext document is vernacular as a whole
 * (its documentSelector match decides) and a `.fw.md` file is vernacular only inside `.v` spans.
 */

/** Letters, marks and digits; the vernacular tokenizer (L9) replaces this. */
export const WORD = /[\p{L}\p{M}\p{N}]+/u;

/** True when `col` of this Markdown line sits inside a `[text]{... .v ...}` span. */
export function inVernSpan(line: string, col: number): boolean {
  for (const m of line.matchAll(/\[([^\]]*)\]\{([^}]*)\}/g)) {
    const start = m.index + 1;
    const end = start + (m[1]?.length ?? 0);
    if (col >= start && col <= end && /(^|\s)\.v(\s|$)/.test(m[2] ?? "")) return true;
  }
  return false;
}

/** The words of a selected text, in order. */
export function wordsOf(text: string): string[] {
  return text.match(new RegExp(WORD.source, "gu")) ?? [];
}
