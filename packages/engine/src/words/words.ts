import type { Extraction } from "@vern/extract";
import type { PanGlossEngine } from "../engine.ts";
import { resolveSpanLanguages } from "../language/index.ts";
import type { Result } from "../types.ts";
import type { RawWord, SourceFile, VernacularFilter } from "./types.ts";

/**
 * Most UTF-16 units sent in one `segment` request. serve refuses a request line over 1,048,576 bytes
 * (`request_too_large`) and JSON spends up to six bytes on a unit (a control character), so 170,000
 * units stay under it whatever the text holds.
 */
const MAX_REQUEST_UNITS = 170_000;
/** Most spans per request is 65,536; stay well below it. */
const MAX_REQUEST_PIECES = 60_000;

/** A run of one span's decoded text, as sent to `segment`; `at` is its start in the span. */
interface Piece {
  span: Extraction["spans"][number];
  at: number;
  text: string;
}

/**
 * The decoded range `[from, to)` of one span (all of it by default) as pieces short enough for one
 * request. A cut falls on whitespace (no word spans it) when there is some near the limit, else
 * between code units, never inside a surrogate pair.
 */
function* piecesOf(
  span: Extraction["spans"][number],
  from = 0,
  to = span.text.length,
): Generator<Piece> {
  const text = span.text;
  let at = from;
  while (to - at > MAX_REQUEST_UNITS) {
    let cut = at + MAX_REQUEST_UNITS;
    const ws = text.slice(cut - 1000, cut).search(/\s\S*$/);
    if (ws >= 0) cut = cut - 1000 + ws + 1;
    else if (isHighSurrogate(text.charCodeAt(cut - 1))) cut--;
    yield { span, at, text: text.slice(at, cut) };
    at = cut;
  }
  yield { span, at, text: text.slice(at, to) };
}

export const isHighSurrogate = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;

/** JSON cannot carry a lone surrogate to serve; U+FFFD has the same length and is not a letter. */
const wellFormed = (s: string): string =>
  s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");

/** The pieces in requests of bounded size. */
function* batches(pieces: Piece[]): Generator<Piece[]> {
  let batch: Piece[] = [];
  let units = 0;
  for (const p of pieces) {
    if (
      batch.length > 0 &&
      (units + p.text.length + 1 > MAX_REQUEST_UNITS || batch.length >= MAX_REQUEST_PIECES)
    ) {
      yield batch;
      batch = [];
      units = 0;
    }
    batch.push(p);
    units += p.text.length + 1;
  }
  if (batch.length > 0) yield batch;
}

/** A word found in a piece: UTF-16 range within the piece's text. */
interface PieceWord {
  piece: Piece;
  start: number;
  end: number;
}

/**
 * The words of the pieces by PanGloss's `segment` op, asked with `hyphens: "join"`, so a single hyphen
 * between two words joins them (`rata-rata`) as PanGloss itself says a word is. The pieces go
 * out as one text, a newline apart (not word-forming, so no word crosses pieces), and each word's
 * range, in UTF-16 units of that text, is placed back in its piece.
 */
async function segmentPieces(
  segmenter: Pick<PanGlossEngine, "segment">,
  batch: Piece[],
  signal?: AbortSignal,
): Promise<Result<PieceWord[]>> {
  const starts: number[] = [];
  let sent = "";
  for (const p of batch) {
    starts.push(sent.length);
    sent += `${wellFormed(p.text)}\n`;
  }
  const r = await segmenter.segment(
    { mode: "words", text: sent, hyphens: "join" },
    signal ? { signal } : {},
  );
  if (!r.ok) return r;
  const out: PieceWord[] = [];
  let i = 0;
  for (const w of r.value.words) {
    while (i + 1 < batch.length && (starts[i + 1] as number) <= w.start) i++;
    const piece = batch[i] as Piece;
    const base = starts[i] as number;
    out.push({ piece, start: w.start - base, end: w.end - base });
  }
  return { ok: true, value: out };
}

/**
 * Decoded units kept either side of a raw window: enough that no word within it is cut by the window's
 * edge, small enough that a hover sends a few hundred characters rather than the paragraph. A word
 * longer than that comes back flagged `cutAtStart`/`cutAtEnd`, and the caller widens the pad.
 */
export const WINDOW_PAD = 256;

/** Smallest decoded index of `span` whose raw offset is at least `raw` (the span's length if none). */
export function decodedAtOrAfter(span: Extraction["spans"][number], raw: number): number {
  let lo = 0;
  let hi = span.text.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (span.map.toRaw(mid) >= raw) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** The decoded range of `span` that covers raw `[a, b]` with padding, or undefined when it misses. */
function windowOf(
  span: Extraction["spans"][number],
  [a, b]: readonly [number, number],
  pad: number,
): [number, number] | undefined {
  if (span.raw[1] < a || span.raw[0] > b) return undefined;
  const text = span.text;
  let from = Math.max(0, decodedAtOrAfter(span, a) - 1 - pad);
  let to = Math.min(text.length, decodedAtOrAfter(span, b + 1) + pad);
  if (from > 0 && isHighSurrogate(text.charCodeAt(from - 1))) from--;
  if (to < text.length && isHighSurrogate(text.charCodeAt(to - 1))) to++;
  return [from, to];
}

/**
 * The words of one already-extracted file: the one place a file's spans become words, whatever asks
 * (a search, the panel, a hover). `vernacular` skips the spans of other languages; `window` (raw
 * offsets) reads only the spans and the stretch of each around it, so a hover does not segment a
 * paragraph. Words come in file order. A failure keeps the words found before it; an abort ends
 * quietly.
 */
export async function wordsOfExtraction(
  file: SourceFile,
  extraction: Extraction,
  opts: {
    segmenter: Pick<PanGlossEngine, "segment">;
    vernacular?: VernacularFilter;
    window?: readonly [number, number];
    /** Units kept either side of the window; default `WINDOW_PAD`. */
    pad?: number;
    signal?: AbortSignal;
  },
): Promise<{ words: RawWord[]; failed?: string }> {
  const filter = opts.vernacular;
  const sources = filter?.sources(file);
  const pieces: Piece[] = [];
  for (const span of extraction.spans) {
    // The window first: deciding a span's language is work a 5 MB file's every other span need not have (#402).
    const w = opts.window ? windowOf(span, opts.window, opts.pad ?? WINDOW_PAD) : undefined;
    if (opts.window && !w) continue;
    if (filter && sources && !filter.accepts(resolveSpanLanguages(span, sources).languages))
      continue;
    pieces.push(...(w ? piecesOf(span, w[0], w[1]) : piecesOf(span)));
  }
  const languagesOf = new Map<Piece["span"], readonly string[]>();
  const words: RawWord[] = [];
  for (const batch of batches(pieces)) {
    if (opts.signal?.aborted) break;
    const r = await segmentPieces(opts.segmenter, batch, opts.signal);
    if (!r.ok) {
      // An aborted search is not a failed file; the caller reports the cancel.
      if (opts.signal?.aborted) break;
      return { words, failed: `word segmentation failed: ${r.error.message}` };
    }
    for (const w of r.value) {
      const { span, at, text } = w.piece;
      const [start, end] = span.map.rangeToRaw([at + w.start, at + w.end]);
      const word: RawWord = { text: text.slice(w.start, w.end), start, end };
      // Longer in the file than as a word (a reference, markup inside it): say where each unit is (#685).
      if (end - start !== w.end - w.start)
        word.units = Array.from({ length: w.end - w.start }, (_, i) => {
          const unit = at + w.start + i;
          const [a, b] = span.map.rangeToRaw([unit, unit + 1]);
          return [a - start, b - start] as const;
        });
      // A word touching an edge the window made (not whitespace or the span's end) may be longer.
      if (w.start === 0 && at > 0 && !/\s/.test(span.text.charAt(at - 1))) word.cutAtStart = true;
      const after = at + text.length;
      if (w.end === text.length && after < span.text.length && !/\s/.test(span.text.charAt(after)))
        word.cutAtEnd = true;
      if (sources) {
        const langs = languagesOf.get(span) ?? resolveSpanLanguages(span, sources).languages;
        languagesOf.set(span, langs);
        word.languages = langs;
      }
      words.push(word);
    }
  }
  return { words };
}
