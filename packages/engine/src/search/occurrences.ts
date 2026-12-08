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

/** Letters, marks and digits; the vernacular tokenizer (L9) replaces this, as it does in the extension. */
const WORD = /[\p{L}\p{M}\p{N}]+/gu;

export interface FindOptions {
  /** Occurrences kept per wordform; the rest are counted. */
  maxOccurrences?: number;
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
export function findWordforms(files: SourceFile[], opts: FindOptions = {}): FoundWordforms {
  const max = opts.maxOccurrences ?? 100;
  const wordforms = new Map<string, WordformOccurrences>();
  const skipped: string[] = [];
  for (const file of files) {
    const extractor = extractorForPath(file.path);
    if (!extractor) {
      skipped.push(file.path);
      continue;
    }
    const starts = lineStarts(file.text);
    for (const span of extractor.extract(file.text).spans) {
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
