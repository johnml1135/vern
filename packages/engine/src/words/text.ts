import type { CodeExtractors } from "@vern/extract";
import type { PanGlossEngine } from "../engine.ts";
import type { Result } from "../types.ts";
import { extractFiles } from "./extract.ts";
import type { RawWord, SourceFile, VernacularFilter } from "./types.ts";
import { WINDOW_PAD, wordsOfExtraction } from "./words.ts";

/** What `wordsOfText` and `wordAtOffset` need beyond the file. */
export type WordsOptions = {
  /** Finds the words of a text (`segment`); the loaded project's writing systems decide what a letter is. */
  segmenter: Pick<PanGlossEngine, "segment">;
  /** Skips the spans of other languages; absent, every span counts. */
  vernacular?: VernacularFilter;
  /** Code extractors, loaded per language on first use; without them code files are skipped. */
  code?: CodeExtractors;
  signal?: AbortSignal;
};

/** The words of the file, or only of the spans and the stretch of each around `window` (raw offsets). */
async function wordsNear(
  file: SourceFile,
  window: readonly [number, number] | undefined,
  opts: WordsOptions,
  pad?: number,
): Promise<Result<RawWord[]>> {
  const [e] = await extractFiles([file], {
    ...(opts.code ? { code: opts.code } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (!e || "skipped" in e) return { ok: true, value: [] };
  if ("error" in e) return { ok: false, error: { code: "unreadable", message: e.error } };
  const { words, failed } = await wordsOfExtraction(file, e.extraction, {
    segmenter: opts.segmenter,
    ...(opts.vernacular ? { vernacular: opts.vernacular } : {}),
    ...(window ? { window } : {}),
    ...(pad === undefined ? {} : { pad }),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  return failed
    ? { ok: false, error: { code: "segment_failed", message: failed } }
    : { ok: true, value: words };
}

/**
 * The words of this file, the same words a search finds: decoded prose only, the project's
 * vernacular only, a single hyphen joining (`rata-rata`), an apostrophe kept (`ng'ombe`). With
 * `range` (raw offsets) the words lying wholly inside it, reading only that stretch of the file.
 * The panel's selection and whole-document runs use this.
 */
export async function wordsOfText(
  file: SourceFile,
  opts: WordsOptions & { range?: readonly [number, number] },
): Promise<Result<RawWord[]>> {
  const r = await wordsNear(file, opts.range, opts);
  if (!r.ok || !opts.range) return r;
  const [a, b] = opts.range;
  return { ok: true, value: r.value.filter((w) => w.start >= a && w.end <= b) };
}

/**
 * The word at a raw offset (a cursor between a word's first and last character, edges included), or
 * undefined where there is none. Segments a window around the offset, not the paragraph, so a hover
 * stays fast.
 */
export async function wordAtOffset(
  file: SourceFile,
  offset: number,
  opts: WordsOptions,
): Promise<Result<RawWord | undefined>> {
  // A word cut by the window's edge may be longer than it looks: widen the window and read again.
  for (let pad = WINDOW_PAD; ; pad *= 4) {
    const r = await wordsNear(file, [offset, offset], opts, pad);
    if (!r.ok) return r;
    const inside = r.value.filter((w) => w.start <= offset && offset <= w.end);
    const hit = inside.find((w) => offset < w.end) ?? inside[0];
    if (!hit || !(hit.cutAtStart || hit.cutAtEnd) || pad > file.text.length)
      return { ok: true, value: hit && stripCuts(hit) };
  }
}

const stripCuts = ({ text, start, end }: RawWord): RawWord => ({ text, start, end });
