import type { PanGlossEngine } from "../engine.ts";
import { fail } from "../internal/util.ts";
import { type CatalogProject, chooseGrammar, type LanguageSources } from "../language/index.ts";
import type { Result, SearchHit } from "../types.ts";
import {
  type Extracted,
  extractFiles,
  type ReadError,
  type SourceFile,
  type VernacularFilter,
} from "../words/index.ts";
import { type FileOmissions, noOmissions } from "./files.ts";
import { type FindOptions, findWordformsIn, type Occurrence, routeSpans } from "./occurrences.ts";
import { type Lexicon, type ResolvedQuery, type ResolvedToken, resolveQuery } from "./resolve.ts";
import {
  type SearchCounts,
  type SearchDeps,
  type SearchOptions,
  searchMorphemes,
} from "./search.ts";

export interface WorkspaceDeps extends SearchDeps {
  lexicon: Lexicon;
  /** Also finds the words of the files (`segment`), with the grammar's own writing systems. */
  engine: Pick<PanGlossEngine, "analyze" | "screen" | "state" | "segment">;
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
  /** Set by `searchWorkspaceRouted`: the project whose grammar answered. */
  project?: string;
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
  /** Words left `undecided` (reason `deadline`) because even a one-word screen hit the serve deadline. */
  deadlineSettled: number;
  /** Files searched, files with no extractor, distinct wordforms found, and wordforms not searched. */
  files: number;
  skipped: string[];
  /** Files with a reader that failed (grammar load, extractor throw); never silent. */
  readErrors: ReadError[];
  /** Files whose extractor reported problems; the host narrows this to those it did not show itself. */
  problemFiles: string[];
  wordforms: number;
  truncated: number;
  /** Routed search only: projects not started because the shared wordform cap was spent (their words were never counted). */
  projectsLeftOut: string[];
  /** Files the limits left out; zero everywhere when none were. */
  omitted: FileOmissions;
  /** What a gloss or category in the query resolved to. */
  resolved: ResolvedToken[];
  /** Streaming search only: word tokens the script prescreen dropped (no letter in the project's scripts). */
  prescreened?: number;
  /** Streaming search only: the limits in force, so a message can name the setting and its value. */
  limits?: SearchLimits;
}

/** The limits of a streaming search; each is a `vern.search.*` setting in the extension. */
export interface SearchLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxWordforms: number;
  maxConfirm: number;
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
  const extracted = await extractFiles(files, {
    ...(opts.code ? { code: opts.code } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  return searchExtracted(deps, resolved.value, extracted, opts);
}

/** `searchWorkspace` over files already extracted, with the query already resolved. */
async function searchExtracted(
  deps: WorkspaceDeps,
  resolvedQuery: ResolvedQuery,
  extracted: readonly Extracted[],
  opts: WorkspaceSearchOptions,
): Promise<Result<WorkspaceOutcome>> {
  const found = await findWordformsIn(extracted, {
    segmenter: deps.engine,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.maxOccurrences === undefined ? {} : { maxOccurrences: opts.maxOccurrences }),
    ...(opts.vernacular ? { vernacular: opts.vernacular } : {}),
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
  const r = await searchMorphemes(deps, resolvedQuery.query, sent, {
    ...opts,
    restrict: resolvedQuery.restrict,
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
      deadlineSettled: r.value.deadlineSettled,
      files: extracted.length - found.skipped.length - found.errors.length,
      skipped: found.skipped,
      readErrors: found.errors,
      problemFiles: found.diagnosed,
      wordforms: all.length,
      truncated: all.length - words.length,
      projectsLeftOut: [],
      omitted: opts.omitted ?? noOmissions(),
      resolved: resolvedQuery.resolved,
    },
  };
}

export interface RoutedSearchDeps {
  /** The projects a span may go to, with their vernacular writing systems. */
  catalog: readonly CatalogProject[];
  defaultProject?: string;
  /** The declared language sources of a file (the host's `LanguageHost`). */
  sources(file: SourceFile): LanguageSources;
  /** Engine, screen and lexicon for one project; loads it on first use, so only projects with spans are asked. */
  depsFor(project: string): Promise<Result<WorkspaceDeps>>;
}

export interface RoutedSearchOptions extends Omit<WorkspaceSearchOptions, "vernacular"> {
  /** Once per file with spans no project matches (skipped, never an error): the host shows one info diagnostic. */
  onUnrouted?: (path: string, spans: number) => void;
}

/**
 * Morpheme search over files whose spans are in different languages (#21): each span goes to the
 * project whose vernacular includes its language (`chooseGrammar`), each project is searched with its
 * own grammar and lexicon, one after another so the pool's resident limit holds, and the hits are
 * merged with the project that answered. Spans no project matches are skipped.
 */
export async function searchWorkspaceRouted(
  deps: RoutedSearchDeps,
  query: unknown,
  files: SourceFile[],
  opts: RoutedSearchOptions = {},
): Promise<Result<WorkspaceOutcome>> {
  const choose = (languages: readonly string[]) =>
    chooseGrammar(languages, deps.catalog, deps.defaultProject)?.project;
  // One extraction per file serves the routing and every project's word-finding. All of them are held
  // for the run; the host's file caps (`collectFiles`) bound that.
  const extracted = await extractFiles(files, {
    ...(opts.code ? { code: opts.code } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (opts.signal?.aborted)
    return { ok: false, error: { code: "cancelled", message: "search cancelled" } };
  const routing = routeSpans(extracted, { sources: deps.sources, choose });
  for (const [path, spans] of routing.unrouted) opts.onUnrouted?.(path, spans);
  const { onUnrouted: _, onDiagnostics, ...rest } = opts;
  let merged: WorkspaceOutcome | undefined;
  // One wordform budget for the whole run, not one per project.
  let budget = opts.maxWordforms ?? DEFAULT_MAX_WORDFORMS;
  const leftOut: string[] = [];
  for (const project of routing.projects) {
    // The cap is spent: starting this project's serve would only count what it must leave out.
    if (merged && budget <= 0) {
      leftOut.push(project);
      continue;
    }
    // A cancelled run must not start another serve.
    if (opts.signal?.aborted)
      return { ok: false, error: { code: "cancelled", message: "search cancelled" } };
    const d = await deps.depsFor(project);
    if (!d.ok) return d;
    const resolved = resolveQuery(query, d.value.lexicon);
    if (!resolved.ok) return resolved;
    const entry = deps.catalog.find((p) => p.project === project);
    if (!entry) return fail("unknown_project", `project ${project} is not in the grammar catalog`);
    const vernacular: VernacularFilter = {
      tags: entry.vernacular,
      sources: deps.sources,
      accepts: (languages) => choose(languages) === project,
    };
    const r = await searchExtracted(d.value, resolved.value, extracted, {
      ...rest,
      maxWordforms: budget,
      // Every run reads the same extraction; its problems are shown once.
      ...(merged || !onDiagnostics ? {} : { onDiagnostics }),
      vernacular,
    });
    if (!r.ok) return r;
    budget -= r.value.wordforms - r.value.truncated;
    const tagged = r.value.hits.map((h) => ({ ...h, project }));
    if (!merged) {
      merged = { ...r.value, hits: tagged };
      continue;
    }
    merged = mergeOutcome(merged, { ...r.value, hits: tagged });
  }
  if (merged) return { ok: true, value: { ...merged, projectsLeftOut: leftOut } };
  // No span goes anywhere: nothing was loaded, nothing was found.
  return {
    ok: true,
    value: {
      hits: [],
      counts: { confirmed: 0, maybe: 0, no: 0, undecided: 0 },
      deadlineSettled: 0,
      files: 0,
      skipped: [],
      readErrors: [],
      problemFiles: [],
      wordforms: 0,
      truncated: 0,
      projectsLeftOut: [],
      omitted: opts.omitted ?? noOmissions(),
      resolved: [],
    },
  };
}

function mergeOutcome(a: WorkspaceOutcome, b: WorkspaceOutcome): WorkspaceOutcome {
  const readErrors = [...a.readErrors];
  for (const e of b.readErrors)
    if (!readErrors.some((x) => x.path === e.path && x.message === e.message)) readErrors.push(e);
  return {
    hits: [...a.hits, ...b.hits].sort((x, y) => ORDER[x.answer] - ORDER[y.answer]),
    counts: {
      confirmed: a.counts.confirmed + b.counts.confirmed,
      maybe: a.counts.maybe + b.counts.maybe,
      no: a.counts.no + b.counts.no,
      undecided: a.counts.undecided + b.counts.undecided,
    },
    deadlineSettled: a.deadlineSettled + b.deadlineSettled,
    files: a.files,
    skipped: a.skipped,
    readErrors,
    problemFiles: [...new Set([...a.problemFiles, ...b.problemFiles])],
    wordforms: a.wordforms + b.wordforms,
    truncated: a.truncated + b.truncated,
    projectsLeftOut: [...a.projectsLeftOut, ...b.projectsLeftOut],
    omitted: a.omitted,
    resolved: a.resolved,
  };
}
