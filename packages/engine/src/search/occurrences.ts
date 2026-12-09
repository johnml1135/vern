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
  matchesVernacular,
  resolveSpanLanguages,
} from "../language/index.ts";
import type { Result } from "../types.ts";
import { yieldToLoop } from "./files.ts";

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
 * One span as pieces short enough for one request. A cut falls on whitespace (no word spans it) when
 * there is some near the limit, else between code units, never inside a surrogate pair.
 */
function* piecesOf(span: Extraction["spans"][number]): Generator<Piece> {
  const text = span.text;
  let at = 0;
  while (text.length - at > MAX_REQUEST_UNITS) {
    let cut = at + MAX_REQUEST_UNITS;
    const ws = text.slice(cut - 1000, cut).search(/\s\S*$/);
    if (ws >= 0) cut = cut - 1000 + ws + 1;
    else if (isHighSurrogate(text.charCodeAt(cut - 1))) cut--;
    yield { span, at, text: text.slice(at, cut) };
    at = cut;
  }
  yield { span, at, text: text.slice(at) };
}

const isHighSurrogate = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;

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
 * The words of the pieces by PanGloss's `segment` op, with vern's one addition: a single hyphen
 * between two words joins them (`rata-rata`), where `segment` ends a word at a hyphen. The pieces go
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
  const r = await segmenter.segment({ mode: "words", text: sent }, signal ? { signal } : {});
  if (!r.ok) return r;
  const out: PieceWord[] = [];
  let i = 0;
  for (const w of r.value.words) {
    while (i + 1 < batch.length && (starts[i + 1] as number) <= w.start) i++;
    const piece = batch[i] as Piece;
    const base = starts[i] as number;
    const word = { piece, start: w.start - base, end: w.end - base };
    const prev = out.at(-1);
    if (prev && prev.piece === piece && word.start === prev.end + 1 && piece.text[prev.end] === "-")
      prev.end = word.end;
    else out.push(word);
  }
  return { ok: true, value: out };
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
): VernacularFilter => ({ tags, sources, accepts: (l) => matchesVernacular(l, tags) });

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
    const sources = filter?.sources(file);
    const pieces = extraction.spans
      .filter(
        (span) =>
          !(filter && sources && !filter.accepts(resolveSpanLanguages(span, sources).languages)),
      )
      .flatMap((span) => [...piecesOf(span)]);
    let failed: string | undefined;
    for (const batch of batches(pieces)) {
      if (opts.signal?.aborted) break;
      const r = await segmentPieces(opts.segmenter, batch, opts.signal);
      if (!r.ok) {
        // An aborted search is not a failed file; the caller reports the cancel.
        if (opts.signal?.aborted) break;
        failed = `word segmentation failed: ${r.error.message}`;
        break;
      }
      for (const w of r.value) {
        const word = w.piece.text.slice(w.start, w.end);
        const [start, end] = w.piece.span.map.rangeToRaw([
          w.piece.at + w.start,
          w.piece.at + w.end,
        ]);
        const entry = wordforms.get(word) ?? { occurrences: [], count: 0 };
        entry.count++;
        if (entry.occurrences.length < max) {
          const line = lineOf(starts, start);
          entry.occurrences.push({
            path: file.path,
            line,
            column: start - (starts[line] as number),
            start,
            end,
          });
        }
        wordforms.set(word, entry);
      }
    }
    if (failed) errors.push({ path: file.path, message: failed });
  }
  return { wordforms, skipped, errors, diagnosed };
}
