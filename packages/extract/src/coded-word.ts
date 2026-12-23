/**
 * Writing over a word whose file text is longer than the word because a letter is saved as a character reference
 * (`&#2960;`, #685). Where the letters are is the reader's offset map, and every write is read back by the reader, so
 * nothing is decoded here and no markup is touched.
 */

import { blockFormatOf } from "./blocks/format.ts";
import { scanBlocks } from "./blocks/scan.ts";
import { stringSource } from "./blocks/source.ts";
import { formatFor } from "./formats.ts";
import { readPieceSteps } from "./markdown.ts";
import { fwmdExtractor, markdownExtractor } from "./markdown-extractors.ts";
import type { Extraction, Span } from "./types.ts";

/** Whether `text` is one character reference, decimal, hex or named. */
export const isCharacterReference = (text: string): boolean =>
  /^&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});$/.test(text);

/**
 * What to write over `[start, end)` of the file so that it reads as `replacement`. Undefined unless the text there is
 * exactly `word`, in letters and references with no markup among them, and a text that reads back right is found.
 * Calls must go forwards through the file: each is read back with the ones before it already written.
 */
export type Rewrite = (
  range: readonly [number, number],
  word: string,
  replacement: string,
) => string | undefined;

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

/** The span and decoded range that are `word` and lie in the file at `[start, end)` with nothing but their letters. */
function locate(
  reading: Extraction,
  textAt: (from: number, to: number) => string,
  [start, end]: readonly [number, number],
  word: string,
): { index: number; from: number; to: number } | undefined {
  for (const [index, span] of reading.spans.entries()) {
    if (start < span.raw[0] || end > span.raw[1]) continue;
    const from = firstIndex(span, (i) => span.map.toRaw(i) >= start);
    let at = start;
    let last: [number, number] | undefined;
    let to = from;
    for (; to < span.text.length && at < end; to++) {
      const r = span.map.rangeToRaw([to, to + 1]);
      // Two units of one reference (a letter outside the BMP) share a range.
      if (last && r[0] === last[0] && r[1] === last[1]) continue;
      const written = textAt(r[0], r[1]);
      if (r[0] !== at || (written !== span.text[to] && !isCharacterReference(written))) return;
      last = r;
      at = r[1];
    }
    // The second unit of a reference that ends the word.
    while (to < span.text.length && last && span.map.rangeToRaw([to, to + 1])[0] === last[0]) to++;
    const same = span.text.slice(from, to).normalize("NFC") === word.normalize("NFC");
    return at === end && same ? { index, from, to } : undefined;
  }
  return undefined;
}

/** `replacement` in plain letters, then with references at its ends (beside bold or italic), then all in references. */
function candidates(replacement: string): string[] {
  const letters = Array.from(replacement);
  const last = letters.length - 1;
  const coded = (which: (i: number) => boolean) =>
    letters.map((c, i) => (which(i) ? `&#${c.codePointAt(0)};` : c)).join("");
  return [
    replacement,
    coded((i) => i === 0),
    coded((i) => i === last),
    coded((i) => i === 0 || i === last),
    coded(() => true),
  ];
}

/** Whether `next` reads as `old` with only that stretch of one span changed to `replacement`. */
function readsAs(
  old: Extraction,
  next: Extraction,
  place: { index: number; from: number; to: number },
  replacement: string,
): boolean {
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

/**
 * For a Markdown or fwmd file, makes a new `Rewrite` (one per set of edits applied together); undefined for every
 * other format, whose escapes vern does not write.
 */
export function rewriterOf(file: {
  path: string;
  text: string;
  languageId?: string | undefined;
}): (() => Rewrite) | undefined {
  const reader = formatFor(file.path, file.languageId, file.text);
  if (!reader || !("extractor" in reader)) return undefined;
  const { extractor } = reader;
  if (extractor !== markdownExtractor && extractor !== fwmdExtractor) return undefined;
  const outline = run(scanBlocks(stringSource(file.text), blockFormatOf(extractor)));
  const context = outline?.context;
  if (!outline || !context) return undefined;

  const read = (index: number, text: string): Extraction => {
    const block = outline.blocks[index] as (typeof outline.blocks)[number];
    return run(
      readPieceSteps(text, {
        context,
        offset: block.start,
        divs: block.openDivs,
        definitions: block.definitions,
        ...(block.inside ? { inside: block.inside } : {}),
      }),
    );
  };

  return () => {
    const blocks = new Map<number, { text: string; reading: Extraction; delta: number }>();
    return ([start, end], word, replacement) => {
      const index = outline.indexAt(start);
      const block = outline.blocks[index];
      // A fence or HTML block is not read here: a gloss line in one does not take references.
      if (!block || block.shape !== undefined || end > block.end) return undefined;
      let state = blocks.get(index);
      if (!state) {
        const text = file.text.slice(block.start, block.end);
        state = { text, reading: read(index, text), delta: 0 };
        blocks.set(index, state);
      }
      const { text, reading, delta } = state;
      const range = [start + delta, end + delta] as const;
      const textAt = (from: number, to: number) => text.slice(from - block.start, to - block.start);
      const place = locate(reading, textAt, range, word);
      if (!place) return undefined;
      for (const written of candidates(replacement)) {
        const next =
          text.slice(0, range[0] - block.start) + written + text.slice(range[1] - block.start);
        const got = read(index, next);
        if (!readsAs(reading, got, place, replacement)) continue;
        blocks.set(index, {
          text: next,
          reading: got,
          delta: delta + written.length - (end - start),
        });
        return written;
      }
      return undefined;
    };
  };
}
