import type { PanGlossEngine } from "../engine.ts";
import type { CatalogProject, LanguageSources } from "../language/index.ts";
import type { ReadingMorph, Result, SearchAnswer, SearchHit } from "../types.ts";
import type { ReadError, SourceFile } from "../words/index.ts";
import type { FileOmissions } from "./files.ts";
import type { Occurrence } from "./occurrences.ts";

export interface WorkspaceDeps {
  /** Answers the query (`queryWords`), traces the rows shown (`analyze`) and finds the words of the files (`segment`). */
  engine: Pick<PanGlossEngine, "analyze" | "queryWords" | "state" | "segment">;
}

export type SearchCounts = Record<SearchAnswer, number>;

/** One gloss, class or category item as PanGloss resolved it, and any item it matched nothing for. */
export interface ResolvedToken {
  token: string;
  kind: string;
  entries: number;
  msas: number;
  absent?: true;
}

export interface WorkspaceHit extends SearchHit {
  /** Set by `searchWorkspaceRouted`: the project whose grammar answered. */
  project?: string;
  occurrences: Occurrence[];
  /** Occurrences in all, of which `occurrences` keeps the first few. */
  occurrenceCount: number;
  /** Tokens per file, exact whatever the cap on `occurrences` (one entry per file the word is in). */
  perFile: Record<string, number>;
  /** `lowercase`: the word as written was not accepted, and its lowercase form's answer stands for it. */
  via?: "lowercase";
  /**
   * A confirmed hit whose morph line has not been traced yet (#284): a row is traced when it is shown (`traceHits`).
   * `form` is the original surface spelling; `readings` the morph ids of the readings that satisfy the query.
   */
  untraced?: { form: string; readings: ReadingMorph[][] };
}

export interface WorkspaceOutcome {
  /** Confirmed first, then undecided; inside each the most tokens first, ties by first appearance. */
  hits: WorkspaceHit[];
  counts: SearchCounts;
  /** Files searched, files with no extractor, distinct wordforms found, and wordforms not searched. */
  files: number;
  skipped: string[];
  /** Files with a reader that failed (grammar load, extractor throw); never silent. */
  readErrors: ReadError[];
  /** Files whose extractor reported problems; the host narrows this to those it did not show itself. */
  problemFiles: string[];
  /** Distinct wordforms PanGloss answered; words it ignores (no letter, another script) are not among them. */
  wordforms: number;
  /** Tokens of the wordforms the wordform limit left unsearched. */
  truncated: number;
  /** Distinct wordforms the wordform limit left unsearched. */
  omittedWords: number;
  /** Files the limits left out; zero everywhere when none were. */
  omitted: FileOmissions;
  /** What the gloss, class and category items resolved to. */
  resolved: ResolvedToken[];
  /** Word tokens PanGloss ignored as not words of the grammar. */
  prescreened?: number;
  /** Streaming search only: the limits in force, so a message can name the setting and its value. */
  limits?: SearchLimits;
  /** What the run covered, as the headline says it: "searched N of M words in X of Y files" (#220). */
  coverage: SearchCoverage;
  /** Tokens (occurrences) of the listed wordforms per answer, the number a count is cited by (#227). */
  tokens: SearchCounts;
  /** The person cancelled before the end. `unreadFiles`: not every file was read, so their number is unknown. */
  stopped?: { unreadFiles: boolean };
  /** Routed search only: projects whose grammar refused the query, so none of their words were searched. */
  refused?: { project: string; message: string }[];
  /** Routed search only: totals per project so removing one can drop only its hits and recompute (#651). */
  byProject?: Record<string, ProjectSearchTotals>;
}

/** One project's share of a routed search's totals (#651). File counts stay on `WorkspaceOutcome` because files are shared across projects. */
export interface ProjectSearchTotals {
  counts: SearchCounts;
  tokens: SearchCounts;
  wordforms: number;
  /** Words found and not answered: a cancel or a refusal. */
  unsearched: number;
  omittedWords: number;
  truncated: number;
  prescreened: number;
  /** What the query resolved to in this project's grammar (#651). */
  resolved?: ResolvedToken[];
}

/**
 * Drops `removedProjects` from a routed search outcome and recomputes totals from `byProject` (#651).
 * Returns `undefined` when totals are not split per project or when no searched project remains (the caller
 * clears the whole outcome instead of stating wrong numbers).
 */
export function withoutProjects(
  outcome: WorkspaceOutcome,
  removedProjects: ReadonlySet<string>,
): WorkspaceOutcome | undefined {
  if (!outcome.byProject) return undefined;
  const remaining = Object.entries(outcome.byProject).filter(([p]) => !removedProjects.has(p));
  if (remaining.length === 0) return undefined;
  const counts: SearchCounts = { confirmed: 0, no: 0, undecided: 0 };
  const tokens: SearchCounts = { confirmed: 0, no: 0, undecided: 0 };
  let wordforms = 0;
  let unsearched = 0;
  let omittedWords = 0;
  let truncated = 0;
  let prescreened = 0;
  let resolved: ResolvedToken[] | undefined;
  const byProject: Record<string, ProjectSearchTotals> = {};
  for (const [p, t] of remaining) {
    byProject[p] = t;
    for (const k of Object.keys(counts) as (keyof SearchCounts)[]) {
      counts[k] += t.counts[k];
      tokens[k] += t.tokens[k];
    }
    wordforms += t.wordforms;
    unsearched += t.unsearched;
    omittedWords += t.omittedWords;
    truncated += t.truncated;
    prescreened += t.prescreened;
    if (resolved === undefined && t.resolved !== undefined) resolved = t.resolved;
  }
  return {
    ...outcome,
    hits: outcome.hits.filter((h) => !h.project || !removedProjects.has(h.project)),
    counts,
    tokens,
    wordforms,
    truncated,
    omittedWords,
    ...(outcome.prescreened !== undefined ? { prescreened } : {}),
    ...(outcome.refused
      ? { refused: outcome.refused.filter((r) => !removedProjects.has(r.project)) }
      : {}),
    resolved: resolved ?? outcome.resolved,
    coverage: {
      words: { searched: wordforms, total: wordforms + unsearched + omittedWords },
      files: outcome.coverage.files,
    },
    byProject,
  };
}

/** Searched and total of one kind: both distinct words and files. A total that is more than searched means the answer is partial. */
export interface CoverageShare {
  searched: number;
  total: number;
}

export interface SearchCoverage {
  words: CoverageShare;
  files: CoverageShare;
}

/** The limits of a streaming search; each is a `vern.search.*` setting in the extension. */
export interface SearchLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxWordforms: number;
}

export const DEFAULT_MAX_WORDFORMS = 20_000;

export const ORDER = { confirmed: 0, undecided: 1, no: 2 } as const;

export interface RoutedSearchDeps {
  /** The projects a span may go to, with their vernacular writing systems. */
  catalog: readonly CatalogProject[];
  defaultProject?: string;
  /** The declared language sources of a file (the host's `LanguageHost`). */
  sources(file: SourceFile): LanguageSources;
  /** The engine for one project; loads it on first use, so only projects with spans are asked. */
  depsFor(project: string): Promise<Result<WorkspaceDeps>>;
}
