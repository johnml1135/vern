/**
 * Writing over a word whose file text is not the word: a letter is saved as a character reference (`&#2960;`, #685), or
 * bold, italic or strikethrough starts or ends inside it (#686). Where the letters are is the reader's offset map, and
 * every write is read back by the reader, so nothing is decoded here and no markup is touched.
 */
import { blockFormatOf } from "./blocks/format.ts";
import { scanBlocks } from "./blocks/scan.ts";
import { rangeText, stringSource, type TextSource } from "./blocks/source.ts";
import type { BlockOutline } from "./blocks/types.ts";
import { formatFor } from "./formats.ts";
import { readPieceSteps } from "./markdown.ts";
import type { Extraction, Span } from "./types.ts";

const REFERENCE = "&(?:#\\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});";
const ONE_REFERENCE = new RegExp(`^${REFERENCE}$`);
const REFERENCE_OR_MARKER = new RegExp(`${REFERENCE}|[*_~]`);
/** The markers a writable word may hold: bold, italic and strikethrough, nothing else. */
const MARKERS = /^(?:\*|_|~~)+$/;
const MARKER_SIDE = /^[*_~]$/;
/** Text that would be markup of its own. */
const MARKUP = /[*_~`[\]\\<>&|]/;

/** Whether `text` is one character reference, decimal, hex or named. */
export const isCharacterReference = (text: string): boolean => ONE_REFERENCE.test(text);

/** Whether a word whose file text is `text` may need a `WordWriter`: it has a character reference or a marker. */
export const needsWriter = (text: string): boolean => REFERENCE_OR_MARKER.test(text);

/**
 * A block longer than this is not written: a menu reads it once and once more per suggestion, synchronously. With five
 * suggestions in a block full of markup that took a median 37 ms at 16 KB and 96 ms at 32 KB, at load 60 on 20 CPUs.
 */
export const MAX_WRITABLE_CHARS = 16 * 1024;

export interface WordWriter {
  /**
   * Whether the file at `[start, end)` is exactly `word`, in letters and references with nothing but bold, italic and
   * strikethrough markers among them.
   */
  holds(range: readonly [number, number], word: string): boolean;
  /**
   * What to write over it so that it reads as `replacement` with every marker where it was and the markup around it
   * unchanged; undefined when it is not held, when it is not clear which side of a marker a letter belongs on, or when
   * no such text is known.
   */
  write(range: readonly [number, number], word: string, replacement: string): string | undefined;
}

function run<T>(steps: Generator<void, T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** The first decoded index of `span` for which `at` holds (`at` turns from false to true once). */
function firstIndex(span: Span, at: (i: number) => boolean): number {
  let lo = 0;
  let hi = span.text.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** One letter of the word, or the two halves of a letter outside the BMP. */
interface Unit {
  /** Offsets in the word's decoded text. */
  d: number;
  e: number;
  /** Its file text. */
  raw: readonly [number, number];
  /** Whether a marker stands between it and the letter before. */
  marked: boolean;
}

interface Place {
  index: number;
  from: number;
  to: number;
  units: Unit[];
}

/**
 * The span and decoded range that are `word` and lie in the file at `[start, end)` with nothing but their letters and
 * the markers inside them.
 */
function locate(
  reading: Extraction,
  textAt: (from: number, to: number) => string,
  [start, end]: readonly [number, number],
  word: string,
): Place | undefined {
  for (const [index, span] of reading.spans.entries()) {
    if (start < span.raw[0] || end > span.raw[1]) continue;
    const from = firstIndex(span, (i) => span.map.toRaw(i) >= start);
    const units: Unit[] = [];
    let at = start;
    let to = from;
    for (; to < span.text.length; to++) {
      const r = span.map.rangeToRaw([to, to + 1]);
      const last = units[units.length - 1];
      // Two units of one reference (a letter outside the BMP) share a range.
      if (last && r[0] === last.raw[0] && r[1] === last.raw[1]) {
        last.e++;
        continue;
      }
      if (at >= end) break;
      const written = textAt(r[0], r[1]);
      if (written !== span.text[to] && !isCharacterReference(written)) return;
      const marked = r[0] !== at;
      if (marked && !(last && r[0] > at && MARKERS.test(textAt(at, r[0])))) return;
      units.push({ d: to - from, e: to - from + 1, raw: r, marked });
      at = r[1];
    }
    const same = span.text.slice(from, to).normalize("NFC") === word.normalize("NFC");
    return at === end && same ? { index, from, to, units } : undefined;
  }
  return undefined;
}

/** Punctuation, a symbol or space: what Markdown's emphasis rules tell apart from a letter beside `*`, `_` and `~`. */
const isEdge = (c: string): boolean => /[\s\p{P}\p{S}]/u.test(c);

/**
 * `replacement` as file text over `old`, which stands between `before` and `after`. Whether bold, italic and
 * strikethrough open and close depends on the kind of character on each side of their markers, so beside a marker the
 * word's end stays the kind it was: a reference (`&`, `;`) where it had one.
 */
function written(
  old: string,
  before: string,
  after: string,
  replacement: string,
): string | undefined {
  if (replacement.trim() !== replacement || MARKUP.test(replacement)) return undefined;
  const letters = Array.from(replacement);
  const ends = [
    [0, old.charAt(0), before],
    [letters.length - 1, old.charAt(old.length - 1), after],
  ] as const;
  for (const [i, was, beside] of ends) {
    const letter = letters[i];
    if (letter === undefined) return undefined;
    // A letter already written as a reference (a word of one letter) starts and ends as punctuation.
    const now = letter.length > 2 ? "&" : letter;
    if (!MARKER_SIDE.test(beside) || isEdge(now) === isEdge(was)) continue;
    if (!isEdge(was)) return undefined;
    letters[i] = `&#${letter.codePointAt(0)};`;
  }
  const to = letters.join("");
  return keepsEdges(old, to, before, after) ? to : undefined;
}

/**
 * Whether `now`, written where `old` stood between `before` and `after`, starts and ends with the kind of character
 * `old` did wherever a marker is beside it. Writing one letter as a reference changes both of its ends.
 */
function keepsEdges(old: string, now: string, before: string, after: string): boolean {
  const same = (beside: string, i: number) =>
    !MARKER_SIDE.test(beside) || isEdge(now.at(i) ?? "") === isEdge(old.at(i) ?? "");
  return same(before, 0) && same(after, -1);
}

/** `replacement` in the normal form `old` is in, so that only letters that differ are seen to differ. */
function inFormOf(old: string, replacement: string): string {
  const form = (["NFC", "NFD"] as const).find((f) => old.normalize(f) === old);
  return form ? replacement.normalize(form) : replacement;
}

/** The count of code points `a` and `b` have in common from the start. */
function shared(a: readonly string[], b: readonly string[]): number {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  return n;
}

/**
 * `replacement` as file text over a word with markers inside it, `file.slice(a, b)`: only the letters that differ are
 * written, and they must lie between the same two markers however the two words are lined up (`hapy` gets its second
 * `p` before or after the first). A marker also stands at the word's end where one is beside it. Undefined when in
 * doubt.
 */
function changed(
  file: string,
  [a, b]: readonly [number, number],
  units: readonly Unit[],
  old: string,
  replacement: string,
): string | undefined {
  // Markup characters that are text here could become markup once their neighbours change, and no word has a space.
  if (/\s/.test(old) || MARKUP.test(old)) return undefined;
  const was = Array.from(old);
  const now = Array.from(replacement);
  const head = shared(was, now);
  const tail = shared([...was].reverse(), [...now].reverse());
  const kept = Math.min(was.length, now.length, head + tail);
  // The first and last code point the change can start at, and how many it takes out.
  const first = kept - Math.min(tail, kept);
  const last = Math.min(head, kept);
  const out = was.length - kept;
  const offset = (i: number) => was.slice(0, i).join("").length;
  const lo = offset(first);
  const hi = offset(last + out);

  const cuts = units.filter((u) => u.marked).map((u) => u.d);
  if (MARKER_SIDE.test(file.charAt(a - 1))) cuts.push(0);
  if (MARKER_SIDE.test(file.charAt(b))) cuts.push(old.length);
  const grows = now.length > was.length;
  // A marker inside the letters that may change; or, for a letter more, one at either end of them.
  if (cuts.some((c) => (grows ? c >= lo && c <= hi : c > lo && c < hi))) return undefined;

  // The stretch between markers that holds the change.
  const inner = units.filter((u) => u.marked).map((u) => u.d);
  const start = Math.max(0, ...inner.filter((c) => c <= lo));
  const end = Math.min(old.length, ...inner.filter((c) => c >= hi && c > start));
  const from = offset(last);
  const to = offset(last + out);
  const put = now.slice(last, last + now.length - kept).join("");
  if (/\s/.test(put) || MARKUP.test(put)) return undefined;
  const stretch = old.slice(start, from) + put + old.slice(to, end);
  // Nothing left between two markers, or a combining mark newly cut off from its letter.
  if (stretch === "") return undefined;
  const mark = /^\p{M}/u;
  if (cuts.includes(start) && mark.test(stretch) && !mark.test(old.slice(start))) return undefined;

  const rawFrom = from === old.length ? b : units.find((u) => u.d === from)?.raw[0];
  const rawTo = from === to ? rawFrom : units.find((u) => u.e === to)?.raw[1];
  const s0 = units.find((u) => u.d === start)?.raw[0];
  const s1 = units.find((u) => u.e === end)?.raw[1];
  if (rawFrom === undefined || rawTo === undefined || s0 === undefined || s1 === undefined) return;
  // As in `written`: beside a marker the stretch starts and ends with the kind of character it did.
  const letters = Array.from(put);
  const before = file.slice(s0, rawFrom);
  const after = file.slice(rawTo, s1);
  const result = () => before + letters.join("") + after;
  for (const atEnd of [false, true]) {
    if (!MARKER_SIDE.test(file.charAt(atEnd ? s1 : s0 - 1))) continue;
    const edge = (t: string) => isEdge(t.charAt(atEnd ? t.length - 1 : 0));
    const wasEdge = edge(file.slice(s0, s1));
    if (edge(result()) === wasEdge) continue;
    const i = atEnd ? letters.length - 1 : 0;
    const letter = letters[i];
    if (!wasEdge || letter === undefined || (atEnd ? after : before) !== "") return undefined;
    letters[i] = `&#${letter.codePointAt(0)};`;
  }
  if (!keepsEdges(file.slice(s0, s1), result(), file.charAt(s0 - 1), file.charAt(s1))) return;
  return file.slice(a, rawFrom) + letters.join("") + file.slice(rawTo, b);
}

/** Whether `next` reads as `old` with only that stretch of one span changed to `replacement`. */
function readsAs(old: Extraction, next: Extraction, place: Place, replacement: string): boolean {
  if (old.spans.length !== next.spans.length) return false;
  return old.spans.every((span, i) => {
    const got = next.spans[i] as Span;
    const want =
      i === place.index
        ? span.text.slice(0, place.from) + replacement + span.text.slice(place.to)
        : span.text;
    return got.text === want && String(got.languages) === String(span.languages);
  });
}

/** The outline of a Markdown or fwmd file, for a caller that holds none; undefined for every other format. */
export function writableOutline(
  path: string,
  languageId: string | undefined,
  text: string,
): BlockOutline | undefined {
  const reader = formatFor(path, languageId, text);
  if (!reader || !("extractor" in reader)) return undefined;
  const format = blockFormatOf(reader.extractor);
  if (format.kind !== "markdown" && format.kind !== "fwmd") return undefined;
  return run(scanBlocks(stringSource(text), format));
}

/**
 * For the Markdown or fwmd text `outline` was made of; undefined for every other format, whose escapes vern does not
 * write. Each block is read once and kept, and each write is read back by itself: a write changes neither the markup
 * nor what stands beside it, so several can be applied together.
 */
export function wordWriter(source: TextSource, outline: BlockOutline): WordWriter | undefined {
  const { context, format } = outline;
  if (!context || (format.kind !== "markdown" && format.kind !== "fwmd")) return undefined;
  const blocks = new Map<number, { text: string; reading: Extraction }>();

  const at = ([start, end]: readonly [number, number], word: string) => {
    const index = outline.indexAt(start);
    const block = outline.blocks[index];
    // A fence or HTML block is not read here: a gloss line in one does not take references.
    if (!block || block.shape !== undefined || end > block.end) return undefined;
    if (block.end - block.start > MAX_WRITABLE_CHARS) return undefined;
    const read = (text: string): Extraction =>
      run(
        readPieceSteps(text, {
          context,
          offset: block.start,
          divs: block.openDivs,
          definitions: block.definitions,
          ...(block.inside ? { inside: block.inside } : {}),
        }),
      );
    let kept = blocks.get(index);
    if (!kept) {
      const text = rangeText(source, block.start, block.end);
      kept = { text, reading: read(text) };
      blocks.set(index, kept);
    }
    const { text, reading } = kept;
    const textAt = (from: number, to: number) => text.slice(from - block.start, to - block.start);
    const place = locate(reading, textAt, [start, end], word);
    const a = start - block.start;
    return place && { place, reading, read, text, a, b: end - block.start, start: block.start };
  };

  return {
    holds: (range, word) => at(range, word) !== undefined,
    write(range, word, replacement) {
      const found = at(range, word);
      if (!found) return undefined;
      const { place, reading, read, text, a, b, start } = found;
      let want = replacement;
      let to: string | undefined;
      if (place.units.some((u) => u.marked)) {
        const old = (reading.spans[place.index] as Span).text.slice(place.from, place.to);
        want = inFormOf(old, replacement);
        const units = place.units.map((u) => ({
          ...u,
          raw: [u.raw[0] - start, u.raw[1] - start] as const,
        }));
        to = changed(text, [a, b], units, old, want);
      } else to = written(text.slice(a, b), text.charAt(a - 1), text.charAt(b), replacement);
      if (to === undefined) return undefined;
      const next = read(text.slice(0, a) + to + text.slice(b));
      return readsAs(reading, next, place, want) ? to : undefined;
    },
  };
}
