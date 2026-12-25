import type { PanGlossEngine } from "../engine.ts";
import type { CatalogProject, LanguageSources } from "../language/index.ts";
import type { Result, SearchHit } from "../types.ts";
import type { ReadError, SourceFile } from "../words/index.ts";
import type { FileOmissions } from "./files.ts";
import type { Occurrence } from "./occurrences.ts";
import type { Lexicon, ResolvedToken } from "./resolve.ts";
import type { SearchCounts, SearchDeps } from "./search.ts";

export interface WorkspaceDeps extends SearchDeps {
  lexicon: Lexicon;
  /** Also finds the words of the files (`segment`), with the grammar's own writing systems. */
  engine: Pick<PanGlossEngine, "analyze" | "readings" | "screen" | "state" | "segment">;
}

export interface WorkspaceHit extends SearchHit {
  /** Set by `searchWorkspaceRouted`: the project whose grammar answered. */
  project?: string;
  occurrences: Occurrence[];
  /** Occurrences in all, of which `occurrences` keeps the first few. */
  occurrenceCount: number;
  /** Tokens per file, exact whatever the cap on `occurrences` (one entry per file the word is in). */
  perFile: Record<string, number>;
  /** `lowercase`: the word as written got `no`, and its lowercase form's answer stands for it. */
  via?: "lowercase";
  /**
   * A confirmed hit whose morph line has not been traced yet (#284): a search settles every survivor untraced and a
   * row is traced when it is shown (`traceHits`). `form` is the spelling the parse confirmed (the lowercase form for `via`).
   */
  untraced?: { form: string };
}

export interface WorkspaceOutcome {
  /** Confirmed first, then maybe, then undecided; input order within each. */
  hits: WorkspaceHit[];
  counts: SearchCounts;
  /** Words left `undecided` (reason `deadline`) because even a one-word screen hit the serve deadline. */
  deadlineSettled: number;
  /** Files searched, files with no extractor, distinct wordforms found, and wordforms not searched. */
  files: number;
  skipped: string[];
  /** Files with a reader that failed (grammar load, extractor throw); never silent. */
  readErrors: ReadError[];
  /** Files whose extractor reported problems; the host narrows this to those it did not show itself. */
  problemFiles: string[];
  /** Distinct wordforms searched. */
  wordforms: number;
  /** Tokens of the wordforms the wordform limit left unsearched (`coverage.words` counts those words). */
  truncated: number;
  /** Files the limits left out; zero everywhere when none were. */
  omitted: FileOmissions;
  /** What a gloss or category in the query resolved to. */
  resolved: ResolvedToken[];
  /** Streaming search only: word tokens the script prescreen dropped (no letter in the project's scripts). */
  prescreened?: number;
  /** Streaming search only: the limits in force, so a message can name the setting and its value. */
  limits?: SearchLimits;
  /** What the run covered, as the headline says it: "searched N of M words in X of Y files" (#220). */
  coverage: SearchCoverage;
  /** Tokens (occurrences) of the listed wordforms per answer, the number a count is cited by (#227). */
  tokens: SearchCounts;
  /** How far the confirming parses got (#221). */
  confirm: ConfirmOutcome;
  /** A search by word class or meaning in a project with Added stems, whose words it did not look at (vern#707). */
  addedStemsUnsearched?: true;
  /** Routed search only: totals per project so removing one can drop only its hits and recompute (#651). */
  byProject?: Record<string, ProjectSearchTotals>;
}

/** One project's share of a routed search's totals (#651). File counts stay on `WorkspaceOutcome` because files are shared across projects. */
export interface ProjectSearchTotals {
  counts: SearchCounts;
  tokens: SearchCounts;
  wordforms: number;
  omittedWords: number;
  truncated: number;
  prescreened: number;
  deadlineSettled: number;
  confirm: { survivors: number; parsed: number };
  /** What the query resolved to under this project's lexicon (#651). */
  resolved?: ResolvedToken[];
  addedStemsUnsearched?: true;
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
  const counts: SearchCounts = { confirmed: 0, maybe: 0, no: 0, undecided: 0 };
  const tokens: SearchCounts = { confirmed: 0, maybe: 0, no: 0, undecided: 0 };
  let wordforms = 0;
  let omittedWords = 0;
  let truncated = 0;
  let prescreened = 0;
  let deadlineSettled = 0;
  let survivors = 0;
  let parsed = 0;
  let addedStemsUnsearched = false;
  let resolved: ResolvedToken[] | undefined;
  const byProject: Record<string, ProjectSearchTotals> = {};
  for (const [p, t] of remaining) {
    byProject[p] = t;
    for (const k of Object.keys(counts) as (keyof SearchCounts)[]) {
      counts[k] += t.counts[k];
      tokens[k] += t.tokens[k];
    }
    wordforms += t.wordforms;
    omittedWords += t.omittedWords;
    truncated += t.truncated;
    prescreened += t.prescreened;
    deadlineSettled += t.deadlineSettled;
    survivors += t.confirm.survivors;
    parsed += t.confirm.parsed;
    if (resolved === undefined && t.resolved !== undefined) resolved = t.resolved;
    if (t.addedStemsUnsearched) addedStemsUnsearched = true;
  }
  const { addedStemsUnsearched: _oldAdded, ...rest } = outcome;
  return {
    ...rest,
    ...(addedStemsUnsearched ? { addedStemsUnsearched: true as const } : {}),
    hits: outcome.hits.filter((h) => !h.project || !removedProjects.has(h.project)),
    counts,
    tokens,
    wordforms,
    truncated,
    ...(outcome.prescreened !== undefined ? { prescreened } : {}),
    deadlineSettled,
    resolved: resolved ?? outcome.resolved,
    coverage: {
      words: { searched: wordforms, total: wordforms + omittedWords },
      files: outcome.coverage.files,
    },
    confirm: {
      survivors,
      parsed,
      stopped: outcome.confirm.stopped,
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

/** The survivors of the screen and how many a parse settled. */
export interface ConfirmOutcome {
  /** Words the screen did not rule out. */
  survivors: number;
  /** Parses spent on them. */
  parsed: number;
  /** The person cancelled while parsing: the words not yet parsed stay Maybe with the reason `confirm.stopped`. */
  stopped: boolean;
}

/** The limits of a streaming search; each is a `vern.search.*` setting in the extension. */
export interface SearchLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxWordforms: number;
  /** Parses at most; the rest stay Maybe with reason `confirm.limit`. Absent: every survivor is parsed (#221). Only a caller that must stay short sets it; nothing in vern does now. */
  maxConfirm?: number;
}

/** Lowercase by the vernacular's own casing rules (Turkish İ and I), composed to NFC; a tag the runtime rejects means no locale. */
export function lowerCase(w: string, tag: string | undefined): string {
  let l: string;
  try {
    l = tag ? w.toLocaleLowerCase(tag) : w.toLowerCase();
  } catch {
    l = w.toLowerCase();
  }
  return l.normalize("NFC");
}

export const DEFAULT_MAX_WORDFORMS = 20_000;

export const ORDER = { confirmed: 0, maybe: 1, undecided: 2, no: 3 } as const;

export interface RoutedSearchDeps {
  /** The projects a span may go to, with their vernacular writing systems. */
  catalog: readonly CatalogProject[];
  defaultProject?: string;
  /** The declared language sources of a file (the host's `LanguageHost`). */
  sources(file: SourceFile): LanguageSources;
  /** Engine, screen and lexicon for one project; loads it on first use, so only projects with spans are asked. */
  depsFor(project: string): Promise<Result<WorkspaceDeps>>;
}
