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
  /** Passed to `findWordforms`: spans in another language are not searched. */
  vernacular?: readonly string[];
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
    ...(opts.vernacular ? { vernacular: opts.vernacular } : {}),
  });
  const all = [...found.wordforms.keys()];
  const cap = opts.maxWordforms ?? DEFAULT_MAX_WORDFORMS;
  const words = all.slice(0, cap);
  // Spell-checker case policy: a capitalised word is also screened in lowercase, and the lowercase
  // answer stands for it when its own is `no`. The extra forms are screened, never reported.
  const lower = (w: string) => w.toLowerCase();
  const sent = [...new Set([...words, ...words.map(lower)])];
  const r = await searchMorphemes(deps, resolved.value.query, sent, opts);
  if (!r.ok) return r;
  const answered = new Map(r.value.hits.map((h) => [h.wordform, h]));
  const hits: WorkspaceHit[] = [];
  const counts: SearchCounts = { confirmed: 0, maybe: 0, no: 0, undecided: 0 };
  for (const w of words) {
    const own = answered.get(w);
    const hit = own ?? answered.get(lower(w));
    if (!hit) {
      counts.no++;
      continue;
    }
    const f = found.wordforms.get(w);
    counts[hit.answer]++;
    hits.push({
      ...hit,
      wordform: w,
      occurrences: f?.occurrences ?? [],
      occurrenceCount: f?.count ?? 0,
    });
  }
  hits.sort((a, b) => ORDER[a.answer] - ORDER[b.answer]);
  return {
    ok: true,
    value: {
      hits,
      counts,
      files: files.length - found.skipped.length,
      skipped: found.skipped,
      wordforms: all.length,
      truncated: all.length - words.length,
      resolved: resolved.value.resolved,
    },
  };
}
