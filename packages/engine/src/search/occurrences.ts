import type { CodeExtractors, Diagnostic } from "@vern/extract";
import type { PanGlossEngine } from "../engine.ts";
import { yieldToLoop } from "../internal/util.ts";
import { type LanguageSources, resolveSpanLanguages } from "../language/index.ts";
import {
  type Extracted,
  extractFiles,
  passesPrescreen,
  type ReadError,
  type SourceFile,
  type VernacularFilter,
  wordsOfExtraction,
} from "../words/index.ts";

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
  /** Tokens per file, exact whatever the cap (one entry per file the word is in, not per token). */
  perFile: Map<string, number>;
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
  /**
   * The project's vernacular scripts (`scriptsOfTags`): a word with no letter in them (or no letter at all) is
   * dropped before it is counted (`passesPrescreen`) and totalled in `prescreened`. Absent: no word is dropped.
   */
  prescreenScripts?: readonly string[];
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
  /** Word tokens `prescreenScripts` dropped (not distinct words: a dropped word is not kept to be counted once). */
  prescreened: number;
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
  let prescreened = 0;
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
      if (opts.prescreenScripts && !passesPrescreen(w.text, opts.prescreenScripts)) {
        prescreened++;
        continue;
      }
      const entry = wordforms.get(w.text) ?? {
        occurrences: [],
        count: 0,
        perFile: new Map<string, number>(),
      };
      entry.count++;
      entry.perFile.set(file.path, (entry.perFile.get(file.path) ?? 0) + 1);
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
  return { wordforms, skipped, errors, diagnosed, prescreened };
}
