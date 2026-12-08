import type { Result, SearchHit } from "../types.ts";
import { findWordforms, type Occurrence, type SourceFile } from "./occurrences.ts";
import { type Lexicon, type ResolvedToken, resolveQuery } from "./resolve.ts";
import {
  type SearchCounts,
  type SearchDeps,
  type SearchOptions,
  searchMorphemes,
} from "./search.ts";

export interface WorkspaceDeps extends SearchDeps {
  lexicon: Lexicon;
}

export interface WorkspaceSearchOptions extends SearchOptions {
  /** Distinct wordforms screened at most; the rest are not searched and are counted in `truncated`. */
  maxWordforms?: number;
  maxOccurrences?: number;
}

export interface WorkspaceHit extends SearchHit {
  occurrences: Occurrence[];
  /** Occurrences in all, of which `occurrences` keeps the first few. */
  occurrenceCount: number;
}

export interface WorkspaceOutcome {
  /** Confirmed first, then maybe, then undecided; input order within each. */
  hits: WorkspaceHit[];
  counts: SearchCounts;
  /** Files searched, files with no extractor, distinct wordforms found, and wordforms not searched. */
  files: number;
  skipped: string[];
  wordforms: number;
  truncated: number;
  /** What a gloss or category in the query resolved to. */
  resolved: ResolvedToken[];
}

export const DEFAULT_MAX_WORDFORMS = 20_000;

const ORDER = { confirmed: 0, maybe: 1, undecided: 2, no: 3 } as const;

/**
 * Morpheme search over workspace files: resolve glosses and categories, find the distinct wordforms
 * the extractors see in the files, search them, and attach each hit's places in the files.
 */
export async function searchWorkspace(
  deps: WorkspaceDeps,
  query: unknown,
  files: SourceFile[],
  opts: WorkspaceSearchOptions = {},
): Promise<Result<WorkspaceOutcome>> {
  const resolved = resolveQuery(query, deps.lexicon);
  if (!resolved.ok) return resolved;
  const found = findWordforms(files, {
    ...(opts.maxOccurrences === undefined ? {} : { maxOccurrences: opts.maxOccurrences }),
  });
  const all = [...found.wordforms.keys()];
  const cap = opts.maxWordforms ?? DEFAULT_MAX_WORDFORMS;
  const words = all.slice(0, cap);
  const r = await searchMorphemes(deps, resolved.value.query, words, opts);
  if (!r.ok) return r;
  const hits = r.value.hits
    .map((h): WorkspaceHit => {
      const w = found.wordforms.get(h.wordform);
      return { ...h, occurrences: w?.occurrences ?? [], occurrenceCount: w?.count ?? 0 };
    })
    .sort((a, b) => ORDER[a.answer] - ORDER[b.answer]);
  return {
    ok: true,
    value: {
      hits,
      counts: r.value.counts,
      files: files.length - found.skipped.length,
      skipped: found.skipped,
      wordforms: all.length,
      truncated: all.length - words.length,
      resolved: resolved.value.resolved,
    },
  };
}
