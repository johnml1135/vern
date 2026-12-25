import type { CodeExtractors, Diagnostic } from "@vern/extract";
import { inBackground } from "../engine.ts";
import { fail } from "../internal/util.ts";
import { type CatalogProject, chooseGrammar } from "../language/index.ts";
import type { Result, ScreenObject } from "../types.ts";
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
import { confirmWord, type SearchCounts, screenMorphemes, traceWord } from "./search.ts";
import {
  lowerCase,
  ORDER,
  type ProjectSearchTotals,
  type RoutedSearchDeps,
  type SearchLimits,
  type WorkspaceDeps,
  type WorkspaceHit,
  type WorkspaceOutcome,
} from "./workspace.ts";

/** Distinct new wordforms collected before they are screened together. */
export const STREAM_BATCH = 2000;

/** Hits a partial outcome lists (the final one lists all), and the places each keeps. */
export const PARTIAL_MAX_HITS = 500;
const PARTIAL_PLACES = 3;

/** Occurrences kept per wordform; the rest are counted. Per-word bounded, so memory does not grow with the corpus. */
export const STREAM_MAX_OCCURRENCES = 100;

export const DEFAULT_SEARCH_LIMITS: SearchLimits = {
  maxFiles: 50_000,
  maxFileBytes: 10_000_000,
  maxWordforms: 500_000,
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
  /** Once every file is read and screened: the survivors parsed so far of all of them (#221). */
  confirming?: { done: number; total: number };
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
  /** Filled with the tokens of every distinct word seen (up to four times the word limit), for `searchMostFrequent`. */
  countWords?: Map<string, number>;
  /** Only these words are admitted past the word limit's gate; the others count as omitted (`searchMostFrequent`'s second pass). */
  admit?: ReadonlySet<string>;
  /** Set by the stream while it runs, for the host to trace shown rows early (#322). */
  control?: StreamControl;
  /** What the host's own limits left out before the candidates were offered; added to the outcome's. */
  omitted?: FileOmissions;
}

/**
 * What a running search lets its host do (#322): `trace` fills in the morph lines of confirmed hits whose rows are on
 * screen while the search is still parsing. The stream sets it when it starts; it traces the run's own hits (a partial
 * outcome only holds copies), one serve call each between the parses, and then pushes a partial at once.
 */
export interface StreamControl {
  trace?: (hits: readonly { wordform: string; project?: string }[]) => Promise<void>;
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
  pending: Map<string, { occurrences: Occurrence[]; count: number; perFile: Map<string, number> }>;
  /** What the screen did not rule out: the only wordforms that keep their places. */
  hits: Map<string, WorkspaceHit>;
  /** The hits no parse has settled yet, with what the screen said of the word as written and of its lowercase form. */
  survivors: Map<string, Survivor>;
  /** The screen's objects for this lane's query, once a batch was screened. */
  objects?: ScreenObject[];
  /** Distinct wordforms the wordform limit left out of this lane (to say how many words, not only tokens). */
  omitted: Set<string>;
  counts: SearchCounts;
  truncated: number;
  prescreened: number;
  deadlineSettled: number;
  confirmSurvivors: number;
  confirmParsed: number;
}

interface Survivor {
  /** The word as written survived the screen. */
  own: boolean;
  /** Its lowercase form (a different word) did. */
  lower: boolean;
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
  let screened = 0;
  let lastPartial = 0;
  /** Survivors and parses of the confirming phase; `undefined` until every file is read and screened. */
  let confirming: { done: number; total: number } | undefined;
  let stopped = false;

  const addError = (e: ReadError) => {
    if (!readErrors.some((x) => x.path === e.path && x.message === e.message)) readErrors.push(e);
  };

  /**
   * The outcome so far. A `partial` one (pushed to the page while the run goes on) lists at most
   * `PARTIAL_MAX_HITS` hits, confirmed first, each with a few places and no per-file counts; its counts, tokens and
   * coverage are exact. The final outcome lists every hit.
   */
  const outcome = (partialView = false): WorkspaceOutcome => {
    const counts: SearchCounts = { confirmed: 0, maybe: 0, no: 0, undecided: 0 };
    const tokens: SearchCounts = { confirmed: 0, maybe: 0, no: 0, undecided: 0 };
    const hits: WorkspaceHit[] = [];
    const byProject: Record<string, ProjectSearchTotals> = {};
    let omittedWords = 0;
    for (const lane of lanes.values()) {
      const laneTokens: SearchCounts = { confirmed: 0, maybe: 0, no: 0, undecided: 0 };
      for (const k of Object.keys(counts) as (keyof SearchCounts)[]) counts[k] += lane.counts[k];
      omittedWords += lane.omitted.size;
      for (const h of lane.hits.values()) {
        tokens[h.answer] += h.occurrenceCount;
        laneTokens[h.answer] += h.occurrenceCount;
        hits.push(lane.project === undefined ? h : { ...h, project: lane.project });
      }
      if (source.routed && lane.project !== undefined) {
        const laneUnsearched = lane.resolved.byStem && (lane.deps.addedStems?.size ?? 0) > 0;
        byProject[lane.project] = {
          counts: { ...lane.counts },
          tokens: laneTokens,
          wordforms: lane.seen.size,
          omittedWords: lane.omitted.size,
          truncated: lane.truncated,
          prescreened: lane.prescreened,
          deadlineSettled: lane.deadlineSettled,
          confirm: {
            survivors: confirming ? lane.confirmSurvivors : lane.survivors.size,
            parsed: lane.confirmParsed,
          },
          resolved: lane.resolved.resolved,
          ...(laneUnsearched ? { addedStemsUnsearched: true as const } : {}),
        };
      }
    }
    hits.sort((a, b) => ORDER[a.answer] - ORDER[b.answer]);
    const listed = partialView
      ? hits
          .slice(0, PARTIAL_MAX_HITS)
          .map((h) => ({ ...h, occurrences: h.occurrences.slice(0, PARTIAL_PLACES), perFile: {} }))
      : hits;
    const readErrorFiles = new Set(readErrors.map((e) => e.path)).size;
    const filesTotal =
      files +
      skipped.length +
      readErrorFiles +
      omitted.files +
      omitted.oversize +
      omitted.overTotal;
    const first = lanes.values().next().value as Lane | undefined;
    const unsearched = [...lanes.values()].some(
      (l) => l.resolved.byStem && (l.deps.addedStems?.size ?? 0) > 0,
    );
    return {
      ...(unsearched ? { addedStemsUnsearched: true as const } : {}),
      ...(source.routed ? { byProject } : {}),
      hits: listed,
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
      coverage: {
        words: { searched: distinct, total: distinct + omittedWords },
        files: { searched: files, total: filesTotal },
      },
      tokens,
      confirm: {
        survivors: confirming?.total ?? survivorCount(),
        parsed: confirming?.done ?? 0,
        stopped,
      },
    };
  };

  const survivorCount = () => {
    let n = 0;
    for (const l of lanes.values()) n += l.survivors.size;
    return n;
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
      ...(confirming ? { confirming: { ...confirming } } : {}),
    });
  };

  async function flush(lane: Lane): Promise<Result<void>> {
    if (lane.pending.size === 0) return { ok: true, value: undefined };
    const words = [...lane.pending.keys()];
    const lower = (w: string) => lowerCase(w, lane.tag);
    // Spell-checker case policy: a capitalised word is also screened in lowercase, and the lowercase
    // answer stands for it when its own is `no`. The extra forms are screened, never reported.
    const sent = [...new Set([...words, ...words.map(lower)])];
    const r = await screenMorphemes(lane.deps, lane.resolved.query, sent, signal);
    if (!r.ok) return r;
    lane.objects = r.value.objects;
    deadlineSettled += r.value.deadlineSettled;
    lane.deadlineSettled += r.value.deadlineSettled;
    const rows = new Map(r.value.rows.map((row) => [row.wordform, row]));
    for (const w of words) {
      const own = rows.get(w);
      const low = rows.get(lower(w));
      const ownLives = own !== undefined && own.answer !== "no";
      const lowLives = low !== undefined && low.answer !== "no" && lower(w) !== w;
      // The word as written stands for itself; its lowercase form stands in only when the word's own answer is no.
      const stand = ownLives ? own : lowLives ? low : undefined;
      if (!stand || stand.answer === "no") {
        lane.counts.no++;
        continue;
      }
      const f = lane.pending.get(w);
      lane.counts[stand.answer]++;
      lane.survivors.set(w, { own: ownLives, lower: lowLives });
      lane.hits.set(w, {
        wordform: w,
        answer: stand.answer,
        analyses: [],
        ...(ownLives ? {} : { via: "lowercase" as const }),
        occurrences: f?.occurrences ?? [],
        occurrenceCount: f?.count ?? 0,
        perFile: Object.fromEntries(f?.perFile ?? []),
      });
    }
    screened += words.length;
    lane.pending.clear();
    partial();
    return { ok: true, value: undefined };
  }

  /** Traces the named confirmed hits now (#322), each at most once: the hit itself is updated, so the final outcome keeps it. */
  async function traceLive(want: readonly { wordform: string; project?: string }[]): Promise<void> {
    let any = false;
    for (const w of want) {
      if (signal?.aborted) break;
      const lane = lanes.get(w.project);
      const hit = lane?.hits.get(w.wordform);
      const untraced = hit?.untraced;
      if (!lane || !hit || !untraced || hit.answer !== "confirmed" || !lane.objects) continue;
      const r = await traceWord(lane.deps, lane.objects, untraced.form, {
        ...(signal ? { signal } : {}),
        restrict: lane.resolved.restrict,
      });
      if (!r.ok) break;
      // The hit may have been traced meanwhile by an earlier, overlapping request.
      if (hit.untraced) {
        hit.analyses = r.value;
        delete hit.untraced;
        any = true;
      }
    }
    if (any) {
      lastPartial = Date.now();
      opts.onPartial?.(outcome(true));
    }
  }
  if (opts.control) opts.control.trace = traceLive;

  function partial(): void {
    const now = Date.now();
    if (opts.onPartial && now - lastPartial >= (opts.partialMs ?? 750)) {
      lastPartial = now;
      opts.onPartial(outcome(true));
    }
  }

  /**
   * Parses the survivors, most frequent first (#221), so what a cancel or a limit leaves unparsed is the least
   * used. A cancel here is not a failure: the run ends with what was parsed, the rest stay Maybe with the reason
   * `confirm.stopped`, and the outcome says so.
   */
  async function confirmSurvivors(): Promise<Result<void>> {
    const queue: { lane: Lane; word: string }[] = [];
    for (const lane of lanes.values()) {
      lane.confirmSurvivors = lane.survivors.size;
      lane.confirmParsed = 0;
      for (const word of lane.survivors.keys()) queue.push({ lane, word });
    }
    const count = (item: { lane: Lane; word: string }) =>
      item.lane.hits.get(item.word)?.occurrenceCount ?? 0;
    queue.sort((x, y) => count(y) - count(x));
    confirming = { done: 0, total: queue.length };
    let budget = limits.maxConfirm ?? Number.POSITIVE_INFINITY;
    progress();
    for (const [at, { lane, word }] of queue.entries()) {
      const hit = lane.hits.get(word);
      const surv = lane.survivors.get(word);
      if (!hit || !surv || !lane.objects) continue;
      if (signal?.aborted || budget <= 0) {
        // Everything from here on is unparsed.
        const why = signal?.aborted ? "confirm.stopped" : "confirm.limit";
        if (signal?.aborted) stopped = true;
        for (const rest of queue.slice(at)) {
          const h = rest.lane.hits.get(rest.word);
          if (h) h.reason = why;
        }
        break;
      }
      const tries = [
        ...(surv.own ? [word] : []),
        ...(surv.lower ? [lowerCase(word, lane.tag)] : []),
      ];
      let settled = false;
      let cutShort = false;
      for (const form of tries) {
        if (budget <= 0) {
          cutShort = true;
          break;
        }
        budget--;
        const c = await confirmWord(lane.deps, lane.objects, form, {
          ...(signal ? { signal } : {}),
          restrict: lane.resolved.restrict,
          trace: false,
        });
        if (!c.ok) {
          // A cancel in flight: this word stays unparsed with the rest.
          if (c.error.code !== "cancelled") return c;
          stopped = true;
          for (const rest of queue.slice(at)) {
            const h = rest.lane.hits.get(rest.word);
            if (h) h.reason = "confirm.stopped";
          }
          return { ok: true, value: undefined };
        }
        if (c.value.kind === "no") continue; // the lowercase form, if it survived, is tried next
        if (form === word) delete hit.via;
        else hit.via = "lowercase";
        settled = true;
        if (c.value.kind === "used") {
          lane.counts[hit.answer]--;
          lane.counts.confirmed++;
          hit.answer = "confirmed";
          hit.analyses = c.value.analyses;
          hit.untraced = { form };
          delete hit.reason;
        } else hit.reason = c.value.reason;
        break;
      }
      if (!settled) {
        if (cutShort) hit.reason = "confirm.limit";
        else {
          // Every form was parsed and none uses the queried object: not a hit.
          lane.counts[hit.answer]--;
          lane.counts.no++;
          lane.hits.delete(word);
        }
      }
      lane.survivors.delete(word);
      lane.confirmParsed++;
      confirming.done++;
      progress();
      partial();
    }
    return { ok: true, value: undefined };
  }

  /** Adds one file's words to a lane; the text of the file is not needed after this. */
  function take(lane: Lane, found: Awaited<ReturnType<typeof findWordformsIn>>["wordforms"]): void {
    for (const [w, f] of found) {
      const counts = opts.countWords;
      if (counts && (counts.has(w) || counts.size < limits.maxWordforms * 4))
        counts.set(w, (counts.get(w) ?? 0) + f.count);
      const hit = lane.hits.get(w);
      if (hit) {
        hit.occurrenceCount += f.count;
        for (const [path, n] of f.perFile) hit.perFile[path] = (hit.perFile[path] ?? 0) + n;
        for (const o of f.occurrences) {
          if (hit.occurrences.length >= STREAM_MAX_OCCURRENCES) break;
          hit.occurrences.push(o);
        }
        continue;
      }
      const wait = lane.pending.get(w);
      if (wait) {
        wait.count += f.count;
        for (const [path, n] of f.perFile)
          wait.perFile.set(path, (wait.perFile.get(path) ?? 0) + n);
        for (const o of f.occurrences) {
          if (wait.occurrences.length >= STREAM_MAX_OCCURRENCES) break;
          wait.occurrences.push(o);
        }
        continue;
      }
      // Screened before and ruled out: nothing to keep.
      if (lane.seen.has(w)) continue;
      if (distinct >= limits.maxWordforms || (opts.admit && !opts.admit.has(w))) {
        truncated += f.count;
        lane.truncated += f.count;
        lane.omitted.add(w);
        continue;
      }
      distinct++;
      lane.seen.add(w);
      lane.pending.set(w, {
        occurrences: [...f.occurrences],
        count: f.count,
        perFile: new Map(f.perFile),
      });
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
      // Gone or unreadable between the listing and the read.
      continue;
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
        segmenter: inBackground<"segment">(lane.deps.engine),
        maxOccurrences: STREAM_MAX_OCCURRENCES,
        prescreenScripts: lane.scripts,
        ...(lane.vernacular ? { vernacular: lane.vernacular } : {}),
        ...(signal ? { signal } : {}),
      });
      if (signal?.aborted) return cancelled();
      prescreened += found.prescreened;
      lane.prescreened += found.prescreened;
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
  if (signal?.aborted) return cancelled();
  const confirmed = await confirmSurvivors();
  if (!confirmed.ok) return confirmed;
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
  survivors: new Map(),
  omitted: new Set(),
  counts: { confirmed: 0, maybe: 0, no: 0, undecided: 0 },
  truncated: 0,
  prescreened: 0,
  deadlineSettled: 0,
  confirmSurvivors: 0,
  confirmParsed: 0,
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
  const resolved = resolveQuery(query, deps.lexicon as Lexicon, deps.addedStems);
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
  // No language (an fwmd file's unmarked text) goes to no grammar.
  const choose = (languages: readonly string[]) =>
    languages.length === 0
      ? undefined
      : chooseGrammar(languages, catalog, deps.defaultProject)?.project;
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
          const resolved = resolveQuery(query, d.value.lexicon, d.value.addedStems);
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

/**
 * A search that, when the word limit cuts words, keeps the most frequent ones instead of the first in file order
 * (#282). `run` is one search over the same files with the extra options given (it must build its candidates afresh
 * each call). The first pass counts every word; only when it was cut, a second pass admits the `maxWordforms`
 * most frequent words (ties by the word). So the common case costs one pass and the capped one costs two.
 */
export async function searchMostFrequent(
  run: (extra: Pick<StreamOptions, "countWords" | "admit">) => Promise<Result<WorkspaceOutcome>>,
  maxWordforms: number = DEFAULT_SEARCH_LIMITS.maxWordforms,
): Promise<Result<WorkspaceOutcome>> {
  const counts = new Map<string, number>();
  const first = await run({ countWords: counts });
  if (!first.ok || first.value.truncated === 0) return first;
  const top = [...counts]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, maxWordforms)
    .map(([w]) => w);
  return run({ admit: new Set(top) });
}
