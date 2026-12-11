import type { CodeExtractors, Diagnostic } from "@vern/extract";
import { fail } from "../internal/util.ts";
import { type CatalogProject, chooseGrammar } from "../language/index.ts";
import type { Result, SearchHit } from "../types.ts";
import {
  extractFiles,
  type ReadError,
  type SourceFile,
  scriptsOfTags,
  type VernacularFilter,
} from "../words/index.ts";
import { type FileCandidate, type FileOmissions, noOmissions } from "./files.ts";
import { findWordformsIn, type Occurrence, routeSpans } from "./occurrences.ts";
import { type Lexicon, type ResolvedQuery, type ResolvedToken, resolveQuery } from "./resolve.ts";
import { type SearchCounts, searchMorphemes } from "./search.ts";
import {
  lowerCase,
  ORDER,
  type RoutedSearchDeps,
  type SearchLimits,
  type WorkspaceDeps,
  type WorkspaceHit,
  type WorkspaceOutcome,
} from "./workspace.ts";

/** Distinct new wordforms collected before they are screened together. */
export const STREAM_BATCH = 2000;

/** Occurrences kept per wordform; the rest are counted. Per-word bounded, so memory does not grow with the corpus. */
export const STREAM_MAX_OCCURRENCES = 100;

export const DEFAULT_SEARCH_LIMITS: SearchLimits = {
  maxFiles: 50_000,
  maxFileBytes: 10_000_000,
  maxWordforms: 500_000,
  maxConfirm: 1000,
};

/** Where a streaming run stands, for a progress notification. */
export interface StreamProgress {
  /** Files read so far, and the path of the latest. */
  files: number;
  path?: string;
  /** Distinct vernacular wordforms seen, and how many of them have been screened. */
  wordforms: number;
  screened: number;
  confirmed: number;
  maybe: number;
  /** Word tokens dropped before the screen for having no letter in the project's scripts. */
  prescreened: number;
}

export interface StreamOptions {
  limits?: Partial<SearchLimits>;
  signal?: AbortSignal;
  code?: CodeExtractors;
  /** Called for every file read, with what its extractor noticed (an empty list when nothing). Advisory. */
  onDiagnostics?: (file: SourceFile, diagnostics: readonly Diagnostic[]) => void;
  /** Routed search only: once per file with spans no project matches. */
  onUnrouted?: (path: string, spans: number) => void;
  /** After every file; the host throttles what it does with it. */
  onProgress?: (p: StreamProgress) => void;
  /** The outcome so far, after a screened batch, at most every `partialMs`. Never holds more than the hits found. */
  onPartial?: (outcome: WorkspaceOutcome) => void;
  partialMs?: number;
  /** Words screened together; default `STREAM_BATCH`. */
  batch?: number;
  /** What the host's own limits left out before the candidates were offered; added to the outcome's. */
  omitted?: FileOmissions;
}

/** One project's share of a run: its grammar, its words, and the hits found so far. */
interface Lane {
  project: string | undefined;
  deps: WorkspaceDeps;
  resolved: ResolvedQuery;
  vernacular?: VernacularFilter;
  scripts: string[];
  tag: string | undefined;
  /** Every distinct wordform given to this lane (screened or pending), so a later file's copy is only counted. */
  seen: Set<string>;
  /** Wordforms waiting for the next batch, with their places. */
  pending: Map<string, { occurrences: Occurrence[]; count: number }>;
  /** What the screen did not rule out: the only wordforms that keep their places. */
  hits: Map<string, WorkspaceHit>;
  counts: SearchCounts;
}

interface Source {
  /** Lanes a file's spans go to, opened on first use; a failure ends the run. */
  lanesOf(
    extracted: Extract<Awaited<ReturnType<typeof extractFiles>>[number], { extraction: unknown }>,
  ): Promise<Result<Lane[]>>;
  /** The lane of a query resolved before any file is read (single project), else none. */
  initial?: Lane[];
  routed: boolean;
}

/** Reads one file at a time, so memory follows the distinct words and the hits, not the corpus. */
async function runStream(
  source: Source,
  candidates: Iterable<FileCandidate> | AsyncIterable<FileCandidate>,
  opts: StreamOptions,
): Promise<Result<WorkspaceOutcome>> {
  const limits: SearchLimits = { ...DEFAULT_SEARCH_LIMITS, ...opts.limits };
  const signal = opts.signal;
  const cancelled = () => fail<WorkspaceOutcome>("cancelled", "search cancelled");
  const batchSize = opts.batch ?? STREAM_BATCH;
  const omitted: FileOmissions = { ...noOmissions(), ...opts.omitted };
  const skipped: string[] = [];
  const readErrors: ReadError[] = [];
  const problemFiles = new Set<string>();
  const lanes = new Map<string | undefined, Lane>();
  for (const l of source.initial ?? []) lanes.set(l.project, l);
  let files = 0;
  let read = 0;
  let distinct = 0;
  let truncated = 0;
  let prescreened = 0;
  let deadlineSettled = 0;
  let confirmLeft = limits.maxConfirm;
  let screened = 0;
  let lastPartial = 0;

  const addError = (e: ReadError) => {
    if (!readErrors.some((x) => x.path === e.path && x.message === e.message)) readErrors.push(e);
  };

  const outcome = (): WorkspaceOutcome => {
    const counts: SearchCounts = { confirmed: 0, maybe: 0, no: 0, undecided: 0 };
    const hits: WorkspaceHit[] = [];
    for (const lane of lanes.values()) {
      for (const k of Object.keys(counts) as (keyof SearchCounts)[]) counts[k] += lane.counts[k];
      for (const h of lane.hits.values())
        hits.push(lane.project === undefined ? h : { ...h, project: lane.project });
    }
    hits.sort((a, b) => ORDER[a.answer] - ORDER[b.answer]);
    const first = lanes.values().next().value as Lane | undefined;
    return {
      hits,
      counts,
      deadlineSettled,
      files,
      skipped,
      readErrors,
      problemFiles: [...problemFiles],
      wordforms: distinct,
      truncated,
      omitted,
      resolved: first?.resolved.resolved ?? ([] as ResolvedToken[]),
      prescreened,
      limits,
    };
  };

  const progress = (path?: string) => {
    let confirmed = 0;
    let maybe = 0;
    for (const l of lanes.values()) {
      confirmed += l.counts.confirmed;
      maybe += l.counts.maybe;
    }
    opts.onProgress?.({
      files: read,
      ...(path ? { path } : {}),
      wordforms: distinct,
      screened,
      confirmed,
      maybe,
      prescreened,
    });
  };

  async function flush(lane: Lane): Promise<Result<void>> {
    if (lane.pending.size === 0) return { ok: true, value: undefined };
    const words = [...lane.pending.keys()];
    const lower = (w: string) => lowerCase(w, lane.tag);
    // Spell-checker case policy: a capitalised word is also screened in lowercase, and the lowercase
    // answer stands for it when its own is `no`. The extra forms are screened, never reported.
    const sent = [...new Set([...words, ...words.map(lower)])];
    const r = await searchMorphemes(lane.deps, lane.resolved.query, sent, {
      ...(signal ? { signal } : {}),
      maxConfirm: confirmLeft,
      restrict: lane.resolved.restrict,
    });
    if (!r.ok) return r;
    confirmLeft = Math.max(0, confirmLeft - r.value.parsed);
    deadlineSettled += r.value.deadlineSettled;
    const answered = new Map<string, SearchHit>(r.value.hits.map((h) => [h.wordform, h]));
    for (const w of words) {
      const own = answered.get(w);
      const viaLower = own ? undefined : answered.get(lower(w));
      const hit = own ?? viaLower;
      if (!hit) {
        lane.counts.no++;
        continue;
      }
      const f = lane.pending.get(w);
      lane.counts[hit.answer]++;
      lane.hits.set(w, {
        ...hit,
        wordform: w,
        ...(viaLower ? { via: "lowercase" as const } : {}),
        occurrences: f?.occurrences ?? [],
        occurrenceCount: f?.count ?? 0,
      });
    }
    screened += words.length;
    lane.pending.clear();
    const now = Date.now();
    if (opts.onPartial && now - lastPartial >= (opts.partialMs ?? 750)) {
      lastPartial = now;
      opts.onPartial(outcome());
    }
    return { ok: true, value: undefined };
  }

  /** Adds one file's words to a lane; the text of the file is not needed after this. */
  function take(lane: Lane, found: Awaited<ReturnType<typeof findWordformsIn>>["wordforms"]): void {
    for (const [w, f] of found) {
      const hit = lane.hits.get(w);
      if (hit) {
        hit.occurrenceCount += f.count;
        for (const o of f.occurrences) {
          if (hit.occurrences.length >= STREAM_MAX_OCCURRENCES) break;
          hit.occurrences.push(o);
        }
        continue;
      }
      const wait = lane.pending.get(w);
      if (wait) {
        wait.count += f.count;
        for (const o of f.occurrences) {
          if (wait.occurrences.length >= STREAM_MAX_OCCURRENCES) break;
          wait.occurrences.push(o);
        }
        continue;
      }
      // Screened before and ruled out: nothing to keep.
      if (lane.seen.has(w)) continue;
      if (distinct >= limits.maxWordforms) {
        truncated += f.count;
        continue;
      }
      distinct++;
      lane.seen.add(w);
      lane.pending.set(w, { occurrences: [...f.occurrences], count: f.count });
    }
  }

  for await (const c of candidates) {
    if (signal?.aborted) return cancelled();
    if (read >= limits.maxFiles) {
      omitted.files++;
      continue;
    }
    if (c.size > limits.maxFileBytes) {
      omitted.oversize++;
      continue;
    }
    let file: SourceFile;
    try {
      file = {
        path: c.path,
        text: await c.read(),
        ...(c.languageId ? { languageId: c.languageId } : {}),
      };
    } catch {
      continue; // gone or unreadable between the listing and the read
    }
    read++;
    const [e] = await extractFiles([file], {
      ...(opts.code ? { code: opts.code } : {}),
      ...(signal ? { signal } : {}),
    });
    if (signal?.aborted) return cancelled();
    if (!e) continue;
    if ("skipped" in e) {
      skipped.push(file.path);
      continue;
    }
    if ("error" in e) {
      addError({ path: file.path, message: e.error });
      continue;
    }
    files++;
    const chosen = await source.lanesOf(e);
    if (!chosen.ok) return chosen;
    if (e.extraction.diagnostics.length > 0) problemFiles.add(file.path);
    try {
      opts.onDiagnostics?.(file, e.extraction.diagnostics);
    } catch {
      // Diagnostics are advisory; the search goes on.
    }
    for (const lane of chosen.value) {
      if (!lanes.has(lane.project)) lanes.set(lane.project, lane);
      const found = await findWordformsIn([e], {
        segmenter: lane.deps.engine,
        maxOccurrences: STREAM_MAX_OCCURRENCES,
        prescreenScripts: lane.scripts,
        ...(lane.vernacular ? { vernacular: lane.vernacular } : {}),
        ...(signal ? { signal } : {}),
      });
      if (signal?.aborted) return cancelled();
      prescreened += found.prescreened;
      for (const err of found.errors) addError(err);
      take(lane, found.wordforms);
      if (lane.pending.size >= batchSize) {
        const done = await flush(lane);
        if (!done.ok) return done;
      }
    }
    progress(file.path);
  }
  if (signal?.aborted) return cancelled();
  for (const lane of lanes.values()) {
    const done = await flush(lane);
    if (!done.ok) return done;
  }
  progress();
  return { ok: true, value: outcome() };
}

const newLane = (
  project: string | undefined,
  deps: WorkspaceDeps,
  resolved: ResolvedQuery,
  vernacular: VernacularFilter | undefined,
): Lane => ({
  project,
  deps,
  resolved,
  ...(vernacular ? { vernacular } : {}),
  scripts: scriptsOfTags(vernacular?.tags ?? []),
  tag: vernacular?.tags[0],
  seen: new Set(),
  pending: new Map(),
  hits: new Map(),
  counts: { confirmed: 0, maybe: 0, no: 0, undecided: 0 },
});

/**
 * Morpheme search that reads the files one at a time (#217): each file is extracted and segmented, only the
 * words in the project's scripts are kept (`prescreen`), new distinct wordforms are screened in batches, and
 * the file's text is dropped. What stays is the set of distinct wordforms seen, and the places of the ones the
 * screen did not rule out (at most `STREAM_MAX_OCCURRENCES` each), so memory follows the vocabulary, not the corpus.
 * A limit that cuts something is reported in the outcome, never silent.
 */
export async function searchWorkspaceStream(
  deps: WorkspaceDeps,
  query: unknown,
  candidates: Iterable<FileCandidate> | AsyncIterable<FileCandidate>,
  opts: StreamOptions & { vernacular?: VernacularFilter } = {},
): Promise<Result<WorkspaceOutcome>> {
  const resolved = resolveQuery(query, deps.lexicon as Lexicon);
  if (!resolved.ok) return resolved;
  const lane = newLane(undefined, deps, resolved.value, opts.vernacular);
  return runStream(
    { routed: false, initial: [lane], lanesOf: async () => ({ ok: true, value: [lane] }) },
    candidates,
    opts,
  );
}

/** Files already in memory as candidates, for callers that hold a scan (Guide queries, the word report). */
export const filesAsCandidates = (files: readonly SourceFile[]): FileCandidate[] =>
  files.map((f) => ({
    path: f.path,
    size: f.text.length,
    ...(f.languageId ? { languageId: f.languageId } : {}),
    read: () => f.text,
  }));

/** `searchWorkspaceStream` over files already read: the in-memory way into the one search path. */
export const searchFiles = (
  deps: WorkspaceDeps,
  query: unknown,
  files: readonly SourceFile[],
  opts: StreamOptions & { vernacular?: VernacularFilter } = {},
): Promise<Result<WorkspaceOutcome>> =>
  searchWorkspaceStream(deps, query, filesAsCandidates(files), opts);

/** `searchWorkspaceStreamRouted` over files already read. */
export const searchFilesRouted = (
  deps: RoutedSearchDeps,
  query: unknown,
  files: readonly SourceFile[],
  opts: StreamOptions = {},
): Promise<Result<WorkspaceOutcome>> =>
  searchWorkspaceStreamRouted(deps, query, filesAsCandidates(files), opts);

/** `searchWorkspaceStream` for files whose spans go to different projects (#21): one lane per project, opened on first use. */
export async function searchWorkspaceStreamRouted(
  deps: RoutedSearchDeps,
  query: unknown,
  candidates: Iterable<FileCandidate> | AsyncIterable<FileCandidate>,
  opts: StreamOptions = {},
): Promise<Result<WorkspaceOutcome>> {
  const catalog: readonly CatalogProject[] = deps.catalog;
  const choose = (languages: readonly string[]) =>
    chooseGrammar(languages, catalog, deps.defaultProject)?.project;
  const opened = new Map<string, Lane>();
  const source: Source = {
    routed: true,
    async lanesOf(e) {
      const routing = routeSpans([e], { sources: deps.sources, choose });
      for (const [path, n] of routing.unrouted) {
        opts.onUnrouted?.(path, n);
      }
      const out: Lane[] = [];
      for (const project of routing.projects) {
        // A cancelled run must not start another serve.
        if (opts.signal?.aborted) return fail("cancelled", "search cancelled");
        let lane = opened.get(project);
        if (!lane) {
          const d = await deps.depsFor(project);
          if (!d.ok) return d;
          const resolved = resolveQuery(query, d.value.lexicon);
          if (!resolved.ok) return resolved;
          const entry = catalog.find((p) => p.project === project);
          if (!entry)
            return fail("unknown_project", `project ${project} is not in the grammar catalog`);
          const vernacular: VernacularFilter = {
            tags: entry.vernacular,
            sources: deps.sources,
            accepts: (languages) => choose(languages) === project,
          };
          lane = newLane(project, d.value, resolved.value, vernacular);
          opened.set(project, lane);
        }
        out.push(lane);
      }
      return { ok: true, value: out };
    },
  };
  // `onUnrouted` fires as files are routed, so a host can show each file's note while the run goes on.
  return runStream(source, candidates, opts);
}
