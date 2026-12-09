import {
  type CodeExtractors,
  type CodeLanguage,
  type Diagnostic,
  type Extraction,
  type Extractor,
  formatFor,
} from "@vern/extract";
import type { PanGlossEngine } from "../engine.ts";
import {
  type LanguageSources,
  resolveSpanLanguages,
  vernacularMatcher,
} from "../language/index.ts";
import type { Result } from "../types.ts";
import { yieldToLoop } from "./files.ts";
import { type RawWord, wordsOfExtraction } from "./words.ts";

/** A file the host read: `path` is the host's name for it, kept in every occurrence. */
export interface SourceFile {
  path: string;
  text: string;
  /** The editor's language id for an open buffer; used when the path's extension names no format. */
  languageId?: string;
}

/** Where a wordform sits in a file. Line and column are 0-based UTF-16 positions; start and end are raw offsets. */
export interface Occurrence {
  path: string;
  line: number;
  column: number;
  start: number;
  end: number;
}

export interface WordformOccurrences {
  /** Capped at `maxOccurrences`; `count` is the true total. */
  occurrences: Occurrence[];
  count: number;
}

const LANGUAGE_NAMES: Record<CodeLanguage, string> = {
  typescript: "TypeScript",
  javascript: "JavaScript",
  python: "Python",
  csharp: "C#",
  rust: "Rust",
};

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A file a reader exists for but could not be read, and why. */
export interface ReadError {
  path: string;
  message: string;
}

/** One file read once: its spans and diagnostics, or why it has none. */
export type Extracted =
  | { file: SourceFile; extraction: Extraction }
  /** No reader for its extension (or no code extractors for a code file). */
  | { file: SourceFile; skipped: true }
  | { file: SourceFile; error: string };

/** No reader is a skip; a reader that cannot start (a grammar that will not load) is an error value. */
async function extractorFor(
  file: SourceFile,
  code: CodeExtractors | undefined,
): Promise<{ extractor: Extractor } | { skipped: true } | { error: string }> {
  const reader = formatFor(file.path, file.languageId);
  if (!reader) return { skipped: true };
  if ("extractor" in reader) return reader;
  if (!code) return { skipped: true };
  try {
    return { extractor: await code.get(reader.code) };
  } catch (e) {
    return { error: `could not load the ${LANGUAGE_NAMES[reader.code]} grammar: ${reason(e)}` };
  }
}

/**
 * Reads each file once: the one extraction a search's routing and word-finding both use. An abort
 * between files returns the files read so far.
 */
export async function extractFiles(
  files: SourceFile[],
  opts: { code?: CodeExtractors; signal?: AbortSignal; sliceMs?: number } = {},
): Promise<Extracted[]> {
  const out: Extracted[] = [];
  const slice = opts.sliceMs ?? 15;
  let sliceStart = Date.now();
  for (const file of files) {
    if (opts.signal?.aborted) break;
    if (Date.now() - sliceStart >= slice) {
      await yieldToLoop();
      sliceStart = Date.now();
    }
    const found = await extractorFor(file, opts.code);
    if (!("extractor" in found)) {
      out.push({ file, ...found });
      continue;
    }
    try {
      out.push({ file, extraction: found.extractor.extract(file.text) });
    } catch (e) {
      out.push({ file, error: `extraction failed: ${reason(e)}` });
    }
  }
  return out;
}

/** Where each span of the files goes, without reading its words (#21). */
export interface SpanRouting {
  /** Projects that at least one span goes to, in order of first span. */
  projects: string[];
  /** Per file, the spans no project matches: skipped, and worth one info diagnostic per file. */
  unrouted: Map<string, number>;
}

/** Routes the spans of already extracted files with `choose`; nothing is segmented or screened, so no grammar loads. */
export function routeSpans(
  extracted: readonly Extracted[],
  opts: {
    sources: (file: SourceFile) => LanguageSources;
    choose(languages: readonly string[]): string | undefined;
  },
): SpanRouting {
  const projects = new Set<string>();
  const unrouted = new Map<string, number>();
  for (const e of extracted) {
    if (!("extraction" in e)) continue; // findWordforms reports it
    const sources = opts.sources(e.file);
    for (const span of e.extraction.spans) {
      const project = opts.choose(resolveSpanLanguages(span, sources).languages);
      if (project) projects.add(project);
      else unrouted.set(e.file.path, (unrouted.get(e.file.path) ?? 0) + 1);
    }
  }
  return { projects: [...projects], unrouted };
}

/**
 * Which spans a search reads: those `accepts` takes, given the span's declared languages (`sources`
 * finds them per file). `tags` are the vernacular writing systems the run's casing rules come from.
 */
export interface VernacularFilter {
  readonly tags: readonly string[];
  readonly sources: (file: SourceFile) => LanguageSources;
  accepts(languages: readonly string[]): boolean;
}

/** One project's vernacular: `chooseGrammar`'s matching, so sr-Latn text is not sr-Cyrl's. */
export const vernacularFilter = (
  tags: readonly string[],
  sources: VernacularFilter["sources"],
): VernacularFilter => ({ tags, sources, accepts: vernacularMatcher(tags) });

export interface FindOptions {
  /** Finds the words of a text (`segment`); the loaded project's writing systems decide what a letter is. */
  segmenter: Pick<PanGlossEngine, "segment">;
  /** Occurrences kept per wordform; the rest are counted. */
  maxOccurrences?: number;
  /**
   * The project's vernacular writing systems. A span whose declared languages (`resolveSpanLanguages`,
   * #20) include none of them is skipped; a span with no language information counts. Absent: every
   * span counts.
   */
  vernacular?: VernacularFilter;
  /** Code extractors, loaded per language on first use; without them code files are skipped. */
  code?: CodeExtractors;
  /**
   * Called for every file that was read, with what its extractor noticed (an empty list when it
   * noticed nothing, so the host can clear). Informational: a throw is ignored, and it never
   * changes what is found.
   */
  onDiagnostics?: (file: SourceFile, diagnostics: readonly Diagnostic[]) => void;
  /** Checked between files; an abort returns the words found so far. */
  signal?: AbortSignal;
  /** Work this long (ms) before yielding to the event loop. Default 15. */
  sliceMs?: number;
}

export interface FoundWordforms {
  /** Distinct wordforms as written (case and form kept), in order of first appearance. */
  wordforms: Map<string, WordformOccurrences>;
  /** Files with no extractor for their extension. */
  skipped: string[];
  /** Files a reader was found for but failed on: a grammar that would not load, or an extractor that threw. */
  errors: ReadError[];
  /** Files whose extractor reported diagnostics, in order read. */
  diagnosed: string[];
}

const lineStarts = (text: string): number[] => {
  const starts = [0];
  for (const m of text.matchAll(/\r\n|\r|\n/g)) starts.push(m.index + m[0].length);
  return starts;
};

function lineOf(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] as number) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** `findWordformsIn` over files it reads itself. */
export async function findWordforms(
  files: SourceFile[],
  opts: FindOptions,
): Promise<FoundWordforms> {
  const extracted = await extractFiles(files, {
    ...(opts.code ? { code: opts.code } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.sliceMs === undefined ? {} : { sliceMs: opts.sliceMs }),
  });
  return findWordformsIn(extracted, opts);
}

/**
 * Every word of the prose the extractors found, with its place in the raw file. Words come from decoded
 * spans (markup, escapes and code are not prose), and each maps back to the raw text through the
 * span's offset map, so a word inside an escape or a Markdown span still lands on the right range.
 */
export async function findWordformsIn(
  extracted: readonly Extracted[],
  opts: FindOptions,
): Promise<FoundWordforms> {
  const max = opts.maxOccurrences ?? 100;
  const wordforms = new Map<string, WordformOccurrences>();
  const skipped: string[] = [];
  const errors: ReadError[] = [];
  const diagnosed: string[] = [];
  const filter = opts.vernacular;
  const slice = opts.sliceMs ?? 15;
  let sliceStart = Date.now();
  for (const e of extracted) {
    if (opts.signal?.aborted) break;
    if (Date.now() - sliceStart >= slice) {
      await yieldToLoop();
      sliceStart = Date.now();
    }
    const file = e.file;
    if ("skipped" in e) {
      skipped.push(file.path);
      continue;
    }
    if ("error" in e) {
      errors.push({ path: file.path, message: e.error });
      continue;
    }
    const extraction = e.extraction;
    const starts = lineStarts(file.text);
    if (extraction.diagnostics.length > 0) diagnosed.push(file.path);
    try {
      opts.onDiagnostics?.(file, extraction.diagnostics);
    } catch {
      // Diagnostics are advisory; the search goes on.
    }
    const { words, failed } = await wordsOfExtraction(file, extraction, {
      segmenter: opts.segmenter,
      ...(filter ? { vernacular: filter } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    for (const w of words) {
      const entry = wordforms.get(w.text) ?? { occurrences: [], count: 0 };
      entry.count++;
      if (entry.occurrences.length < max) {
        const line = lineOf(starts, w.start);
        entry.occurrences.push({
          path: file.path,
          line,
          column: w.start - (starts[line] as number),
          start: w.start,
          end: w.end,
        });
      }
      wordforms.set(w.text, entry);
    }
    if (failed) errors.push({ path: file.path, message: failed });
  }
  return { wordforms, skipped, errors, diagnosed };
}

/** What `wordsOfText` and `wordAtOffset` need beyond the file. */
export type WordsOptions = Pick<FindOptions, "segmenter" | "vernacular" | "code" | "signal">;

async function wordsNear(
  file: SourceFile,
  window: readonly [number, number] | undefined,
  opts: WordsOptions,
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
  const r = await wordsNear(file, [offset, offset], opts);
  if (!r.ok) return r;
  const inside = r.value.filter((w) => w.start <= offset && offset <= w.end);
  return { ok: true, value: inside.find((w) => offset < w.end) ?? inside[0] };
}
