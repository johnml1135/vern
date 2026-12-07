// Character and position helpers shared by the parser, writer and validator.

/** Maps UTF-16 offsets to 1-based line/column and back. */
export class LineIndex {
  readonly starts: number[] = [0];
  readonly text: string;
  constructor(text: string) {
    this.text = text;
    for (let i = 0; i < text.length; i++) if (text[i] === "\n") this.starts.push(i + 1);
  }
  position(offset: number): { line: number; column: number } {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((this.starts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - (this.starts[lo] ?? 0) + 1 };
  }
  lineText(line: number): string {
    const s = this.starts[line - 1] ?? 0;
    const e = this.starts[line] ?? this.text.length + 1;
    return this.text.slice(s, e - 1);
  }
}

/** Characters the writer spells as numeric references so a person can see them. */
// biome-ignore lint/suspicious/noMisleadingCharacterClass: the class lists invisible code points one by one
const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠎​‌‎‏⁠-⁤‪-‮⁦-⁯ㅤﾠ￹-￻]/u;

export function isInvisible(ch: string): boolean {
  return INVISIBLE.test(ch);
}

export function hex(code: number): string {
  return code.toString(16).toUpperCase();
}

export const isLetterOrDigit = (ch: string | undefined): boolean =>
  ch !== undefined && /^[\p{L}\p{N}]$/u.test(ch);
export const isMark = (ch: string | undefined): boolean => ch !== undefined && /^\p{M}$/u.test(ch);
export const isWhitespace = (ch: string | undefined): boolean =>
  ch === undefined || /^\s$/u.test(ch);

/** Splits into code points, keeping lone surrogates as single units. */
export function codePoints(s: string): string[] {
  return Array.from(s);
}

export function isLoneSurrogate(ch: string): boolean {
  if (ch.length !== 1) return false;
  const c = ch.charCodeAt(0);
  return c >= 0xd800 && c <= 0xdfff;
}

/** Levenshtein distance for "nearest" suggestions. */
export function distance(a: string, b: string): number {
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0] ?? 0;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j] ?? 0;
      dp[j] = Math.min(
        (dp[j] ?? 0) + 1,
        (dp[j - 1] ?? 0) + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = tmp;
    }
  }
  return dp[b.length] ?? 0;
}

export function nearest(name: string, choices: string[]): string[] {
  const scored = choices
    .map((c) => ({ c, d: distance(name.toLowerCase(), c.toLowerCase()) }))
    .filter((x) => x.d <= Math.max(2, Math.floor(name.length / 3)))
    .sort((x, y) => x.d - y.d);
  return scored.map((x) => x.c);
}
