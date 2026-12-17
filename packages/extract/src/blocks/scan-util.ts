import type { Hasher } from "./hash.ts";
import { LIMITS } from "./types.ts";

/**
 * Calls `fn(start, end, next)` for each line of `text`: `text.slice(start, end)` is the line without its end, `next`
 * where the following line starts (CR, LF and CRLF end a line). Stops when `fn` returns `true`. A text that ends with a
 * line end has no empty last line here; the caller knows about it from `TextSource.lineCount`.
 */
export function eachLine(
  text: string,
  fn: (start: number, end: number, next: number) => boolean | undefined,
): void {
  let i = 0;
  const n = text.length;
  while (i < n) {
    let j = i;
    while (j < n) {
      const c = text.charCodeAt(j);
      if (c === 10 || c === 13) break;
      j++;
    }
    let next = j;
    if (j < n) next = text.charCodeAt(j) === 13 && text.charCodeAt(j + 1) === 10 ? j + 2 : j + 1;
    if (fn(i, j, next) === true) return;
    i = next;
  }
}

/** A line with nothing but spaces and tabs: what markdown-it and the plain reader call blank. */
export function isBlank(text: string, start = 0, end = text.length): boolean {
  for (let i = start; i < end; i++) {
    const c = text.charCodeAt(i);
    if (c !== 32 && c !== 9) return false;
  }
  return true;
}

/** A 32-bit FNV-1a of `text[start, end)` that picks cut points: the same line is picked or not wherever it stands. */
export function lineHash(text: string, start: number, end: number): number {
  let h = 2166136261;
  for (let i = start; i < end; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Whether a cut falls before a line that starts a piece of `size` characters from the last cut: after `minPieceChars`
 * when the line's own hash says so (about one line in 64, so what a typed letter changes stays one piece or two), and
 * at the first chance after `maxPieceChars` whatever the hash says.
 */
export function pickCut(size: number, hash: number, bits = 6): boolean {
  return (
    size >= LIMITS.maxPieceChars ||
    (size >= LIMITS.minPieceChars && (hash & ((1 << bits) - 1)) === 0)
  );
}

/** Hashes `text` in steps of `stepChars`, calling `step` between them so the caller can yield. */
export function* hashSteps(hasher: Hasher, text: string): Generator<void> {
  for (let i = 0; i < text.length; i += LIMITS.stepChars) {
    hasher.update(text.slice(i, i + LIMITS.stepChars));
    yield;
  }
}
