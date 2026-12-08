import type { PanGlossEngine } from "../engine.ts";
import type { Result, SearchHit } from "../types.ts";
import { type FileOmissions, noOmissions } from "./files.ts";
import {
  type FindOptions,
  findWordforms,
  type Occurrence,
  type ReadError,
  type SourceFile,
} from "./occurrences.ts";
import { type Lexicon, type ResolvedToken, resolveQuery } from "./resolve.ts";
import {
  type SearchCounts,
  type SearchDeps,
  type SearchOptions,
  searchMorphemes,
} from "./search.ts";

export interface WorkspaceDeps extends SearchDeps {
  lexicon: Lexicon;
  /** Also finds the words of the files (`segment`), with the grammar's own writing systems. */
  engine: Pick<PanGlossEngine, "analyze" | "state" | "segment">;
}

export interface WorkspaceSearchOptions extends SearchOptions {
  /** Distinct wordforms screened at most; the rest are not searched and are counted in `truncated`. */
  maxWordforms?: number;
  maxOccurrences?: number;
  /** Passed to `findWordforms`: spans in another language are not searched. */
  vernacular?: FindOptions["vernacular"];
  /** Passed to `findWordforms`: code extractors and the diagnostics callback. */
  code?: FindOptions["code"];
  onDiagnostics?: FindOptions["onDiagnostics"];
  /** What the host's file limits left out; reported back in the outcome. */
  omitted?: FileOmissions;
}

export interface WorkspaceHit extends SearchHit {
  occurrences: Occurrence[];
  /** Occurrences in all, of which `occurrences` keeps the first few. */
  occurrenceCount: number;
  /** `lowercase`: the word as written got `no`, and its lowercase form's answer stands for it. */
  via?: "lowercase";
}

export interface WorkspaceOutcome {
  /** Confirmed first, then maybe, then undecided; input order within each. */
  hits: WorkspaceHit[];
  counts: SearchCounts;
  /** Files searched, files with no extractor, distinct wordforms found, and wordforms not searched. */
  files: number;
  skipped: string[];
  /** Files with a reader that failed (grammar load, extractor throw); never silent. */
  readErrors: ReadError[];
  /** Files whose extractor reported problems; the host narrows this to those it did not show itself. */
  problemFiles: string[];
  wordforms: number;
  truncated: number;
  /** Files the limits left out; zero everywhere when none were. */
  omitted: FileOmissions;
  /** What a gloss or category in the query resolved to. */
  resolved: ResolvedToken[];
}

/** Lowercase by the vernacular's own casing rules (Turkish İ and I), composed to NFC; a tag the runtime rejects means no locale. */
function lowerCase(w: string, tag: string | undefined): string {
  let l: string;
  try {
    l = tag ? w.toLocaleLowerCase(tag) : w.toLowerCase();
  } catch {
    l = w.toLowerCase();
  }
  return l.normalize("NFC");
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
  const found = await findWordforms(files, {
    segmenter: deps.engine,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.maxOccurrences === undefined ? {} : { maxOccurrences: opts.maxOccurrences }),
    ...(opts.vernacular ? { vernacular: opts.vernacular } : {}),
    ...(opts.code ? { code: opts.code } : {}),
    ...(opts.onDiagnostics ? { onDiagnostics: opts.onDiagnostics } : {}),
  });
  if (opts.signal?.aborted)
    return { ok: false, error: { code: "cancelled", message: "search cancelled" } };
  const all = [...found.wordforms.keys()];
  const cap = opts.maxWordforms ?? DEFAULT_MAX_WORDFORMS;
  const words = all.slice(0, cap);
  // Spell-checker case policy: a capitalised word is also screened in lowercase, and the lowercase
  // answer stands for it when its own is `no`. The extra forms are screened, never reported.
  // The first vernacular writing system's tag decides the casing rules for the whole run; a project
  // with several vernaculars (one Turkic, one not) would need the tag per span (#20), not per run.
  const tag = opts.vernacular?.tags[0];
  const lower = (w: string) => lowerCase(w, tag);
  const sent = [...new Set([...words, ...words.map(lower)])];
  const r = await searchMorphemes(deps, resolved.value.query, sent, {
    ...opts,
    restrict: resolved.value.restrict,
  });
  if (!r.ok) return r;
  const answered = new Map(r.value.hits.map((h) => [h.wordform, h]));
  const hits: WorkspaceHit[] = [];
  const counts: SearchCounts = { confirmed: 0, maybe: 0, no: 0, undecided: 0 };
  for (const w of words) {
    const own = answered.get(w);
    const viaLower = own ? undefined : answered.get(lower(w));
    const hit = own ?? viaLower;
    if (!hit) {
      counts.no++;
      continue;
    }
    const f = found.wordforms.get(w);
    counts[hit.answer]++;
    hits.push({
      ...hit,
      wordform: w,
      ...(viaLower ? { via: "lowercase" as const } : {}),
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
      files: files.length - found.skipped.length - found.errors.length,
      skipped: found.skipped,
      readErrors: found.errors,
      problemFiles: found.diagnosed,
      wordforms: all.length,
      truncated: all.length - words.length,
      omitted: opts.omitted ?? noOmissions(),
      resolved: resolved.value.resolved,
    },
  };
}
