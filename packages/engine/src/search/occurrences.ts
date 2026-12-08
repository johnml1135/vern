import {
  type Extractor,
  fwmdExtractor,
  jsonExtractor,
  markdownExtractor,
  plainTextExtractor,
  resxExtractor,
  tmxExtractor,
  usfmExtractor,
  xliffExtractor,
  xmlExtractor,
} from "@vern/extract";
import { resolveSpanLanguages } from "../language/index.ts";
import { yieldToLoop } from "./files.ts";

/** A file the host read: `path` is the host's name for it, kept in every occurrence. */
export interface SourceFile {
  path: string;
  text: string;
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

const BY_EXTENSION: [string, Extractor][] = [
  [".fw.md", fwmdExtractor],
  [".md", markdownExtractor],
  [".markdown", markdownExtractor],
  [".txt", plainTextExtractor],
  [".usfm", usfmExtractor],
  [".sfm", usfmExtractor],
  [".json", jsonExtractor],
  [".xml", xmlExtractor],
  [".xlf", xliffExtractor],
  [".xliff", xliffExtractor],
  [".tmx", tmxExtractor],
  [".resx", resxExtractor],
];

/** The glob the host lists to find files this module reads. */
export const SEARCHABLE_EXTENSIONS: readonly string[] = [
  ...new Set(BY_EXTENSION.map(([e]) => e.slice(e.lastIndexOf(".") + 1))),
];

export function extractorForPath(path: string): Extractor | undefined {
  const p = path.toLowerCase();
  return BY_EXTENSION.find(([ext]) => p.endsWith(ext))?.[1];
}

/**
 * Letters, marks and digits, with an apostrophe (' or \u2019) or a hyphen kept when it sits between two of them.
 * TODO(#913): replace with PanGloss's segment op; this is the placeholder (L9).
 */
const WORD = /[\p{L}\p{M}\p{N}]+(?:['\u2019-][\p{L}\p{M}\p{N}]+)*/gu;

const primary = (tag: string): string => tag.toLowerCase().split("-")[0] as string;

export interface FindOptions {
  /** Occurrences kept per wordform; the rest are counted. */
  maxOccurrences?: number;
  /**
   * The project's vernacular writing systems. A span whose declared languages (`resolveSpanLanguages`,
   * #20) include none of them is skipped; a span with no language information counts. Tags match by
   * primary subtag (`id` accepts `id-ID`). Absent: every span counts.
   */
  vernacular?: readonly string[];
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

/**
 * Every word of the prose the extractors find, with its place in the raw file. Words come from decoded
 * spans (markup, escapes and code are not prose), and each maps back to the raw text through the
 * span's offset map, so a word inside an escape or a Markdown span still lands on the right range.
 */
export async function findWordforms(
  files: SourceFile[],
  opts: FindOptions = {},
): Promise<FoundWordforms> {
  const max = opts.maxOccurrences ?? 100;
  const wordforms = new Map<string, WordformOccurrences>();
  const skipped: string[] = [];
  const vern = opts.vernacular && opts.vernacular.length > 0 ? opts.vernacular : undefined;
  const slice = opts.sliceMs ?? 15;
  let sliceStart = Date.now();
  for (const file of files) {
    if (opts.signal?.aborted) break;
    if (Date.now() - sliceStart >= slice) {
      await yieldToLoop();
      sliceStart = Date.now();
    }
    const extractor = extractorForPath(file.path);
    if (!extractor) {
      skipped.push(file.path);
      continue;
    }
    const starts = lineStarts(file.text);
    for (const span of extractor.extract(file.text).spans) {
      if (
        vern &&
        !resolveSpanLanguages(span, { default: vern[0] as string }).languages.some((l) =>
          vern.some((v) => primary(v) === primary(l)),
        )
      )
        continue;
      for (const m of span.text.matchAll(WORD)) {
        const [start, end] = span.map.rangeToRaw([m.index, m.index + m[0].length]);
        const entry = wordforms.get(m[0]) ?? { occurrences: [], count: 0 };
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
        wordforms.set(m[0], entry);
      }
    }
  }
  return { wordforms, skipped };
}
