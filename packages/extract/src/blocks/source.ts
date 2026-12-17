/**
 * Where block reading gets its text. A host hands over a line-range view of a document instead of one joined string:
 * VS Code answers `text` from `doc.getText(range)` and the offsets from `offsetAt` / `positionAt`, so a scan of a 20 MB
 * document never holds more than about `RANGE_CHARS` of it at once. A file read from disk, or a test, uses
 * `stringSource`.
 *
 * Lines end with CR, LF or CRLF (what VS Code and markdown-it both count). Every offset is a UTF-16 code unit.
 */
export interface TextSource {
  /** Length of the whole text. */
  readonly length: number;
  /** Number of lines; a text that ends with a line end has a last, empty line, as in VS Code. */
  readonly lineCount: number;
  /** Offset where `line` starts; `offsetAt(lineCount)` is `length`. Cheap: it must not read the text. */
  offsetAt(line: number): number;
  /** The line holding `offset` (the last line for `offset === length`). Cheap. */
  lineAt(offset: number): number;
  /** Lines `[from, to)` with their line ends, as `getText` of that range gives them. */
  text(from: number, to: number): string;
}

/** The most text one range of lines is asked for when a scan or read walks a text (a single longer line is asked alone). */
export const RANGE_CHARS = 32 * 1024;

/** Start offset of every line of `text`, ending with `text.length` (CR, LF and CRLF all end a line). */
function lineStartsOf(text: string): Int32Array {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
    if (c === 13 || c === 10) starts.push(i + 1);
  }
  return Int32Array.from(starts);
}

/** A `TextSource` over a string already in memory. */
export function stringSource(text: string): TextSource {
  const starts = lineStartsOf(text);
  const lineCount = starts.length;
  return {
    length: text.length,
    lineCount,
    offsetAt: (line) => (line >= lineCount ? text.length : (starts[Math.max(0, line)] as number)),
    lineAt(offset) {
      let lo = 0;
      let hi = lineCount - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if ((starts[mid] as number) <= offset) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    },
    text: (from, to) =>
      text.slice(
        from >= lineCount ? text.length : (starts[from] as number),
        to >= lineCount ? text.length : (starts[to] as number),
      ),
  };
}

/** The text in `[start, end)`, read as whole lines and cut to the range. Read it in pieces when it can be long. */
export function rangeText(source: TextSource, start: number, end: number): string {
  if (end <= start) return "";
  const first = source.lineAt(start);
  const last = source.lineAt(end - 1);
  const text = source.text(first, last + 1);
  const from = start - source.offsetAt(first);
  return text.slice(from, from + (end - start));
}

/**
 * Line ranges that cover lines `[from, to)` in pieces of about `RANGE_CHARS`, never splitting a line: the ranges a
 * scan reads one after another instead of joining the lot. A line longer than the range comes alone.
 */
export function* lineRanges(
  source: TextSource,
  from: number,
  to: number,
  chars = RANGE_CHARS,
): Generator<[number, number]> {
  let a = from;
  while (a < to) {
    const limit = source.offsetAt(a) + chars;
    let b = Math.min(to, source.lineAt(Math.min(limit, source.length)) + 1);
    if (b <= a) b = a + 1;
    // `lineAt(limit)` is the line holding the limit: end the range before it unless it is the first one.
    if (b - 1 > a && source.offsetAt(b) > limit) b--;
    yield [a, b];
    a = b;
  }
}

/**
 * The text of block `[start, end)` in pieces of about `RANGE_CHARS`, never joined: a block of one piece is read with one
 * `text` call, a longer one range by range.
 */
export function* blockPieces(source: TextSource, start: number, end: number): Generator<string> {
  if (end - start <= RANGE_CHARS) {
    yield rangeText(source, start, end);
    return;
  }
  for (const [a, b] of lineRanges(source, source.lineAt(start), source.lineAt(end - 1) + 1)) {
    const text = source.text(a, b);
    const o = source.offsetAt(a);
    yield text.slice(Math.max(start, o) - o, Math.min(end, o + text.length) - o);
  }
}
