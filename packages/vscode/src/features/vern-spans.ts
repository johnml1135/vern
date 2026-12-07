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

/**
 * The words in the selected part of each line, in order. With `onlyVern` (a `.fw.md` file) a word
 * counts only when it sits inside a `.v` span.
 */
export function selectedWords(
  lines: readonly { text: string; from: number; to: number }[],
  onlyVern: boolean,
): string[] {
  const out: string[] = [];
  for (const { text, from, to } of lines) {
    for (const m of text.matchAll(new RegExp(WORD.source, "gu"))) {
      const start = m.index;
      if (start < from || start + m[0].length > to) continue;
      if (onlyVern && !inVernSpan(text, start)) continue;
      out.push(m[0]);
    }
  }
  return out;
}

/** The words of a selected text, in order. */
export function wordsOf(text: string): string[] {
  return text.match(new RegExp(WORD.source, "gu")) ?? [];
}
