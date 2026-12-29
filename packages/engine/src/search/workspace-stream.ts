import type { CodeExtractors, Diagnostic } from "@vern/extract";
import { inBackground } from "../engine.ts";
import { fail } from "../internal/util.ts";
import { type CatalogProject, chooseGrammar } from "../language/index.ts";
import type { Query, QueryMember, QueryWordRow, Result } from "../types.ts";
import {
  extractFiles,
  type ReadError,
  type SourceFile,
  type VernacularFilter,
} from "../words/index.ts";
import { type FileCandidate, type FileOmissions, noOmissions } from "./files.ts";
import { findWordformsIn, type Occurrence, routeSpans } from "./occurrences.ts";
import { traceWord } from "./trace.ts";
import {
  ORDER,
  type ProjectSearchTotals,
  type ResolvedToken,
  type RoutedSearchDeps,
  type SearchCounts,
  type SearchCoverage,
  type SearchLimits,
  type WorkspaceDeps,
  type WorkspaceHit,
  type WorkspaceOutcome,
} from "./workspace.ts";

/** Distinct new wordforms sent to `queryWords` together. The serve answers one request at a time, so a chunk delays a hover. */
export const QUERY_CHUNK_WORDS = 500;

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
  /** Distinct vernacular wordforms found, and how many of them PanGloss has answered. */
  wordforms: number;
  searched: number;
  confirmed: number;
  /** Word tokens PanGloss ignored as not words of the grammar. */
  prescreened: number;
}

export interface StreamOptions {
  limits?: Partial<SearchLimits>;
  /** An abort ends the run with what PanGloss has answered, marked `stopped`. */
  signal?: AbortSignal;
  code?: CodeExtractors;
  /** Called for every file read, with what its extractor noticed (an empty list when nothing). Advisory. */
  onDiagnostics?: (file: SourceFile, diagnostics: readonly Diagnostic[]) => void;
  /** Routed search only: once per file with spans no project matches. */
  onUnrouted?: (path: string, spans: number) => void;
  /** After every file and every answered chunk; the host throttles what it does with it. */
  onProgress?: (p: StreamProgress) => void;
  /** The outcome so far, after an answered chunk, at most every `partialMs`. Never holds more than the hits found. */
  onPartial?: (outcome: WorkspaceOutcome) => void;
  partialMs?: number;
  /** Words sent together; default `QUERY_CHUNK_WORDS`. */
  batch?: number;
  /** Filled with what each lane saw (up to four times the word limit of words in all), for `searchMostFrequent`. */
  tally?: Map<string | undefined, LaneTally>;
  /**
   * `searchMostFrequent`'s second pass, per lane: only `words` are admitted past the word limit's gate, the others
   * count as omitted; `ignored` are words PanGloss already said are not words of the grammar. A lane already
   * `refused` (with the grammar's message) is never asked, and its words take no place under the limit.
   */
  admit?: ReadonlyMap<
    string | undefined,
    { words: ReadonlySet<string>; ignored: ReadonlySet<string>; refused?: string }
  >;
  /** Set by the stream while it runs, for the host to trace shown rows early (#322). */
  control?: StreamControl;
  /** What the host's own limits left out before the candidates were offered; added to the outcome's. */
  omitted?: FileOmissions;
}

/** What one lane of a first pass leaves for `searchMostFrequent`. */
export interface LaneTally {
  /** Tokens of each distinct word. */
  counts: Map<string, number>;
  /** Words already answered, and among them or since, the ones PanGloss ignored. */
  seen: ReadonlySet<string>;
  ignored: Set<string>;
  /** Why the grammar refused the query: its words are never searched and take no place under the limit. */
  refused?: string;
  ask(words: string[]): ReturnType<WorkspaceDeps["engine"]["queryWords"]>;
}

/**
 * What a running search lets its host do (#322): `trace` fills in the morph lines of confirmed hits whose rows are on
 * screen while the search is still running. The stream sets it when it starts; it traces the run's own hits (a partial
 * outcome only holds copies), one serve call each between the chunks, and then pushes a partial at once.
 */
export interface StreamControl {
  trace?: (hits: readonly { wordform: string; project?: string }[]) => Promise<void>;
}

interface Places {
  occurrences: Occurrence[];
  count: number;
  perFile: Map<string, number>;
  /** Order of first appearance, over all lanes. */
  seq: number;
}

/** One project's share of a run: its grammar, its words, and the hits found so far. */
interface Lane {
  project: string | undefined;
  deps: WorkspaceDeps;
  vernacular?: VernacularFilter;
  /** Every distinct wordform admitted to this lane, so a later file's copy is only counted. */
  seen: Set<string>;
  /** Wordforms PanGloss ignored: their later tokens are only counted as such. */
  ignored: Set<string>;
  /** Wordforms waiting for the next chunk, with their places. */
  pending: Map<string, Places>;
  /** The used and undecided wordforms: the only ones that keep their places. */
  hits: Map<string, WorkspaceHit>;
  seq: Map<WorkspaceHit, number>;
  /** Distinct wordforms the wordform limit left out of this lane (to say how many words, not only tokens). */
  omitted: Set<string>;
  /** How the grammar took the query's items; empty until a chunk is answered. */
  members: QueryMember[];
  counts: SearchCounts;
  searched: number;
  truncated: number;
  prescreened: number;
  /** Routed only: why the grammar refused the query; its words are then not searched. */
  refused?: string;
  unsearched: number;
}

interface Source {
  /** Lanes a file's spans go to, opened on first use; a failure ends the run. */
  lanesOf(
    extracted: Extract<Awaited<ReturnType<typeof extractFiles>>[number], { extraction: unknown }>,
  ): Promise<Result<Lane[]>>;
  /** The lane opened before any file is read (single project), else none. */
  initial?: Lane[];
  routed: boolean;
}

const allAbsent = (members: readonly QueryMember[]): boolean =>
  members.length > 0 && members.every((m) => m.status === "absent");

const noMatch = (members: readonly QueryMember[]) =>
  fail<never>(
    "no_match",
    `Nothing in the grammar matches ${members.map((m) => JSON.stringify(m.token)).join(" or ")}.`,
  );

/** The gloss, class and category items, and every item no searched grammar matched. */
function resolvedOf(lanes: readonly (readonly QueryMember[])[]): ResolvedToken[] {
  const first = lanes.find((m) => m.length > 0) ?? [];
  return first.flatMap((own, i): ResolvedToken[] => {
    const found = lanes.map((m) => m[i]).find((m) => m?.status === "followed");
    const m = found ?? own;
    if (found && m.kind !== "category" && m.kind !== "class") return [];
    return [
      {
        token: m.token,
        kind: m.kind,
        entries: m.entries + m.suppliedEntries,
        msas: m.msas + m.suppliedEntries,
        ...(found ? {} : { absent: true as const }),
      },
    ];
  });
}

/**
 * Each item with whether it ends the listing, so one is taken ahead. A listing may end early on an abort, which is
 * then not its end.
 */
async function* withLast<T>(
  items: Iterable<T> | AsyncIterable<T>,
  aborted: () => boolean,
): AsyncGenerator<{ item: T; last: boolean }> {
  let held: { item: T } | undefined;
  for await (const item of items) {
    if (held) yield { item: held.item, last: false };
    held = { item };
  }
  if (held) yield { item: held.item, last: !aborted() };
}

/** Reads one file at a time, so memory follows the distinct words and the hits, not the corpus. */
async function runStream(
  source: Source,
  query: Query,
  candidates: Iterable<FileCandidate> | AsyncIterable<FileCandidate>,
  opts: StreamOptions,
): Promise<Result<WorkspaceOutcome>> {
  const limits: SearchLimits = { ...DEFAULT_SEARCH_LIMITS, ...opts.limits };
  const signal = opts.signal;
  const aborted = () => signal?.aborted === true;
  const chunk = opts.batch ?? QUERY_CHUNK_WORDS;
  const omitted: FileOmissions = { ...noOmissions(), ...opts.omitted };
  const skipped: string[] = [];
  const readErrors: ReadError[] = [];
  const problemFiles = new Set<string>();
  const lanes = new Map<string | undefined, Lane>();
  /** Words counted into `opts.tally`, over all lanes. */
  let counted = 0;
  function open(lane: Lane): void {
    if (lanes.has(lane.project)) return;
    lanes.set(lane.project, lane);
    const known = opts.admit?.get(lane.project);
    for (const w of known?.ignored ?? []) lane.ignored.add(w);
    if (known?.refused !== undefined) lane.refused = known.refused;
    opts.tally?.set(lane.project, {
      counts: new Map(),
      seen: lane.seen,
      ignored: lane.ignored,
      ask: (words) =>
        lane.deps.engine.queryWords(query, words, opts.signal ? { signal: opts.signal } : {}),
    });
  }
  for (const l of source.initial ?? []) open(l);
  let files = 0;
  let read = 0;
  /** Words admitted and not ignored, over all lanes: what the wordform limit counts. */
  let distinct = 0;
  let sequence = 0;
  let lastPartial = 0;
  let unreadFiles = false;

  const addError = (e: ReadError) => {
    if (!readErrors.some((x) => x.path === e.path && x.message === e.message)) readErrors.push(e);
  };

  const sum = (of: (l: Lane) => number) => [...lanes.values()].reduce((n, l) => n + of(l), 0);

  /**
   * The outcome so far. A `partial` one (pushed to the page while the run goes on) lists at most
   * `PARTIAL_MAX_HITS` hits, each with a few places and no per-file counts; its counts, tokens and coverage are
   * exact. The final outcome lists every hit.
   */
  const outcome = (partialView = false): WorkspaceOutcome => {
    const counts: SearchCounts = { confirmed: 0, no: 0, undecided: 0 };
    const tokens: SearchCounts = { confirmed: 0, no: 0, undecided: 0 };
    const found: { hit: WorkspaceHit; seq: number; project: string | undefined }[] = [];
    const byProject: Record<string, ProjectSearchTotals> = {};
    const refused: { project: string; message: string }[] = [];
    for (const lane of lanes.values()) {
      const laneTokens: SearchCounts = { confirmed: 0, no: 0, undecided: 0 };
      for (const k of Object.keys(counts) as (keyof SearchCounts)[]) counts[k] += lane.counts[k];
      for (const h of lane.hits.values()) {
        tokens[h.answer] += h.occurrenceCount;
        laneTokens[h.answer] += h.occurrenceCount;
        found.push({ hit: h, seq: lane.seq.get(h) as number, project: lane.project });
      }
      if (source.routed && lane.project !== undefined) {
        if (lane.refused !== undefined)
          refused.push({ project: lane.project, message: lane.refused });
        byProject[lane.project] = {
          counts: { ...lane.counts },
          tokens: laneTokens,
          wordforms: lane.searched,
          unsearched: lane.pending.size + lane.unsearched,
          omittedWords: lane.omitted.size,
          truncated: lane.truncated,
          prescreened: lane.prescreened,
          resolved: resolvedOf([lane.members]),
        };
      }
    }
    found.sort(
      (a, b) =>
        ORDER[a.hit.answer] - ORDER[b.hit.answer] ||
        b.hit.occurrenceCount - a.hit.occurrenceCount ||
        a.seq - b.seq,
    );
    const listed = (partialView ? found.slice(0, PARTIAL_MAX_HITS) : found).map(
      ({ hit, project }) => {
        const h = project === undefined ? hit : { ...hit, project };
        return partialView
          ? { ...h, occurrences: h.occurrences.slice(0, PARTIAL_PLACES), perFile: {} }
          : h;
      },
    );
    const searched = sum((l) => l.searched);
    const unsearched = sum((l) => l.pending.size + l.unsearched);
    const omittedWords = sum((l) => l.omitted.size);
    const readErrorFiles = new Set(readErrors.map((e) => e.path)).size;
    const stopped = aborted() && (unreadFiles || sum((l) => l.pending.size) > 0);
    const coverage: SearchCoverage = {
      words: { searched, total: searched + unsearched + omittedWords },
      files: {
        searched: files,
        total:
          files +
          skipped.length +
          readErrorFiles +
          omitted.files +
          omitted.oversize +
          omitted.overTotal,
      },
      ...(stopped ? { stopped: { unreadFiles } } : {}),
    };
    return {
      ...(source.routed ? { byProject } : {}),
      ...(refused.length > 0 ? { refused } : {}),
      hits: listed,
      counts,
      files,
      skipped,
      readErrors,
      problemFiles: [...problemFiles],
      wordforms: searched,
      truncated: sum((l) => l.truncated),
      omittedWords,
      omitted,
      resolved: resolvedOf([...lanes.values()].map((l) => l.members)),
      prescreened: sum((l) => l.prescreened),
      limits,
      coverage,
      tokens,
    };
  };

  const progress = (path?: string) =>
    opts.onProgress?.({
      files: read,
      ...(path ? { path } : {}),
      wordforms: distinct,
      searched: sum((l) => l.searched),
      confirmed: sum((l) => l.counts.confirmed),
      prescreened: sum((l) => l.prescreened),
    });

  function partial(): void {
    const now = Date.now();
    if (opts.onPartial && now - lastPartial >= (opts.partialMs ?? 750)) {
      lastPartial = now;
      opts.onPartial(outcome(true));
    }
  }

  /** Records one answered word; an ignored one is no word of the grammar, so only its tokens are counted. */
  function settle(lane: Lane, row: QueryWordRow): void {
    const w = row.wordform;
    const places = lane.pending.get(w) as Places;
    lane.pending.delete(w);
    if (row.answer === "ignored") {
      lane.ignored.add(w);
      lane.prescreened += places.count;
      distinct--;
      return;
    }
    lane.searched++;
    if (row.answer === "not-used") {
      lane.counts.no++;
      return;
    }
    const answer = row.answer === "used" ? "confirmed" : "undecided";
    lane.counts[answer]++;
    const hit: WorkspaceHit = {
      wordform: w,
      answer,
      analyses: [],
      ...(answer === "undecided" && row.reason !== undefined ? { reason: row.reason } : {}),
      ...(row.form === "lowercase" ? { via: "lowercase" as const } : {}),
      ...(row.readings ? { untraced: { form: w, readings: row.readings } } : {}),
      occurrences: places.occurrences,
      occurrenceCount: places.count,
      perFile: Object.fromEntries(places.perFile),
    };
    lane.hits.set(w, hit);
    lane.seq.set(hit, places.seq);
  }

  /** Sends full chunks of the lane's waiting words, or every waiting word with `all`. */
  async function flush(lane: Lane, all = false): Promise<Result<void>> {
    const done = { ok: true as const, value: undefined };
    while (!aborted() && lane.pending.size >= (all ? 1 : chunk)) {
      const words: string[] = [];
      for (const w of lane.pending.keys()) {
        words.push(w);
        if (words.length >= chunk) break;
      }
      const r = await lane.deps.engine.queryWords(query, words, signal ? { signal } : {});
      if (!r.ok) {
        if (r.error.code === "cancelled") return done;
        if (!source.routed || r.error.code !== "query_refused") return r;
        // Another project's entry is unknown to this grammar: it has no hits here, and the outcome says so.
        lane.refused = r.error.message;
        const t = opts.tally?.get(lane.project);
        if (t) t.refused = r.error.message;
        lane.unsearched += lane.pending.size;
        // They take no place under the word limit.
        distinct -= lane.pending.size;
        lane.pending.clear();
        return done;
      }
      if (lane.members.length === 0) lane.members = r.value.members;
      if (!source.routed && allAbsent(lane.members)) return noMatch(lane.members);
      for (const row of r.value.rows) settle(lane, row);
      progress();
      partial();
      if (r.value.cancelled) return done;
    }
    return done;
  }

  /** Traces the named confirmed hits now (#322), each at most once: the hit itself is updated, so the final outcome keeps it. */
  async function traceLive(want: readonly { wordform: string; project?: string }[]): Promise<void> {
    let any = false;
    for (const w of want) {
      if (aborted()) break;
      const lane = lanes.get(w.project);
      const hit = lane?.hits.get(w.wordform);
      const untraced = hit?.untraced;
      if (!lane || !hit || !untraced) continue;
      const r = await traceWord(lane.deps.engine, untraced.form, untraced.readings, signal);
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

  /** Adds one file's words to a lane; the text of the file is not needed after this. */
  async function take(
    lane: Lane,
    found: Awaited<ReturnType<typeof findWordformsIn>>["wordforms"],
  ): Promise<Result<void>> {
    for (const [w, f] of found) {
      const counts = opts.tally?.get(lane.project)?.counts;
      if (counts && (counts.has(w) || counted < limits.maxWordforms * 4)) {
        if (!counts.has(w)) counted++;
        counts.set(w, (counts.get(w) ?? 0) + f.count);
      }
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
      if (lane.ignored.has(w)) {
        lane.prescreened += f.count;
        continue;
      }
      // Answered before and not used: nothing to keep.
      if (lane.seen.has(w)) continue;
      // At the limit, answer what waits first: PanGloss may ignore some of it, which frees their places.
      if (distinct >= limits.maxWordforms && lane.pending.size > 0 && !lane.omitted.has(w)) {
        const sent = await flush(lane, true);
        if (!sent.ok) return sent;
      }
      // Never searched, so it takes no place under the limit. After the flush, which may be what got the lane refused.
      if (lane.refused !== undefined && !lane.omitted.has(w)) {
        lane.seen.add(w);
        lane.unsearched++;
        continue;
      }
      if (
        distinct >= limits.maxWordforms ||
        lane.omitted.has(w) ||
        (opts.admit && !opts.admit.get(lane.project)?.words.has(w))
      ) {
        lane.truncated += f.count;
        lane.omitted.add(w);
        continue;
      }
      lane.seen.add(w);
      distinct++;
      lane.pending.set(w, {
        occurrences: [...f.occurrences],
        count: f.count,
        perFile: new Map(f.perFile),
        seq: sequence++,
      });
    }
    return { ok: true, value: undefined };
  }

  /** The listing's last file was read and every lane took its words. */
  let allRead = false;
  for await (const { item: c, last } of withLast(candidates, aborted)) {
    if (aborted()) break;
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
    if (aborted()) break;
    if (!e) continue;
    if ("skipped" in e) {
      skipped.push(file.path);
      continue;
    }
    if ("error" in e) {
      addError({ path: file.path, message: e.error });
      continue;
    }
    const chosen = await source.lanesOf(e);
    if (!chosen.ok) {
      if (aborted()) break;
      return chosen;
    }
    if (e.extraction.diagnostics.length > 0) problemFiles.add(file.path);
    try {
      opts.onDiagnostics?.(file, e.extraction.diagnostics);
    } catch {
      // Diagnostics are advisory; the search goes on.
    }
    files++;
    let took = 0;
    for (const lane of chosen.value) {
      open(lane);
      const found = await findWordformsIn([e], {
        segmenter: inBackground<"segment">(lane.deps.engine),
        maxOccurrences: STREAM_MAX_OCCURRENCES,
        ...(lane.vernacular ? { vernacular: lane.vernacular } : {}),
        ...(signal ? { signal } : {}),
      });
      if (aborted()) break;
      for (const err of found.errors) addError(err);
      const taken = await take(lane, found.wordforms);
      if (!taken.ok) return taken;
      took++;
      const sent = await flush(lane);
      if (!sent.ok) return sent;
    }
    if (took === chosen.value.length) allRead = last;
    if (aborted()) break;
    progress(file.path);
  }
  // The listing itself ends early on an abort, so any abort before this point left files unread.
  unreadFiles = aborted() && !allRead;
  for (const lane of lanes.values()) {
    const sent = await flush(lane, true);
    if (!sent.ok) return sent;
  }
  progress();
  const all = [...lanes.values()];
  if (
    source.routed &&
    !aborted() &&
    all.length > 0 &&
    all.every((l) => l.refused !== undefined || allAbsent(l.members))
  ) {
    const absent = all.find((l) => allAbsent(l.members));
    return absent ? noMatch(absent.members) : fail("query_refused", all[0]?.refused as string);
  }
  return { ok: true, value: outcome() };
}

const newLane = (
  project: string | undefined,
  deps: WorkspaceDeps,
  vernacular: VernacularFilter | undefined,
): Lane => ({
  project,
  deps,
  ...(vernacular ? { vernacular } : {}),
  seen: new Set(),
  ignored: new Set(),
  pending: new Map(),
  hits: new Map(),
  seq: new Map(),
  omitted: new Set(),
  members: [],
  counts: { confirmed: 0, no: 0, undecided: 0 },
  searched: 0,
  truncated: 0,
  prescreened: 0,
  unsearched: 0,
});

/**
 * Morpheme search that reads the files one at a time (#217): each file is extracted and segmented, new distinct
 * wordforms are sent to `queryWords` in chunks as they are read, and the file's text is dropped. What stays is the set
 * of distinct wordforms seen, and the places of the waiting and listed ones (at most `STREAM_MAX_OCCURRENCES` each),
 * so memory follows the vocabulary, not the corpus. A limit that cuts something is reported in the outcome, never
 * silent.
 */
export async function searchWorkspaceStream(
  deps: WorkspaceDeps,
  query: Query,
  candidates: Iterable<FileCandidate> | AsyncIterable<FileCandidate>,
  opts: StreamOptions & { vernacular?: VernacularFilter } = {},
): Promise<Result<WorkspaceOutcome>> {
  const lane = newLane(undefined, deps, opts.vernacular);
  return runStream(
    { routed: false, initial: [lane], lanesOf: async () => ({ ok: true, value: [lane] }) },
    query,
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
  query: Query,
  files: readonly SourceFile[],
  opts: StreamOptions & { vernacular?: VernacularFilter } = {},
): Promise<Result<WorkspaceOutcome>> =>
  searchWorkspaceStream(deps, query, filesAsCandidates(files), opts);

/** `searchWorkspaceStreamRouted` over files already read. */
export const searchFilesRouted = (
  deps: RoutedSearchDeps,
  query: Query,
  files: readonly SourceFile[],
  opts: StreamOptions = {},
): Promise<Result<WorkspaceOutcome>> =>
  searchWorkspaceStreamRouted(deps, query, filesAsCandidates(files), opts);

/** `searchWorkspaceStream` for files whose spans go to different projects (#21): one lane per project, opened on first use. */
export async function searchWorkspaceStreamRouted(
  deps: RoutedSearchDeps,
  query: Query,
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
          const entry = catalog.find((p) => p.project === project);
          if (!entry)
            return fail("unknown_project", `project ${project} is not in the grammar catalog`);
          const vernacular: VernacularFilter = {
            tags: entry.vernacular,
            sources: deps.sources,
            accepts: (languages) => choose(languages) === project,
          };
          lane = newLane(project, d.value, vernacular);
          opened.set(project, lane);
        }
        out.push(lane);
      }
      return { ok: true, value: out };
    },
  };
  // `onUnrouted` fires as files are routed, so a host can show each file's note while the run goes on.
  return runStream(source, query, candidates, opts);
}

/**
 * The `max` most frequent words (ties by the word) PanGloss does not ignore, per lane; undefined on a cancel.
 * `onAnswered` is told how many more words PanGloss has answered so far.
 */
async function mostFrequent(
  tally: ReadonlyMap<string | undefined, LaneTally>,
  max: number,
  onAnswered: (words: number) => void,
): Promise<Result<NonNullable<StreamOptions["admit"]> | undefined>> {
  const admit = new Map<string | undefined, { words: Set<string>; ignored: Set<string> }>();
  const ranked: { project: string | undefined; t: LaneTally; w: string; n: number }[] = [];
  for (const [project, t] of tally) {
    admit.set(project, { words: new Set(), ignored: t.ignored });
    for (const [w, n] of t.counts) ranked.push({ project, t, w, n });
  }
  ranked.sort((a, b) => b.n - a.n || (a.w < b.w ? -1 : a.w > b.w ? 1 : 0));
  const sent = new Set<LaneTally>();
  let answered = 0;
  /** Asks a lane about those of `next` it has not answered; false on a cancel. */
  async function ask(t: LaneTally, next: typeof ranked): Promise<Result<boolean>> {
    // A word the first pass left out was never sent, so whether PanGloss ignores it is not known yet.
    const unknown = next
      .filter((x) => x.t === t && !t.seen.has(x.w) && !t.ignored.has(x.w))
      .map((x) => x.w);
    if (t.refused !== undefined || unknown.length === 0) return { ok: true, value: true };
    sent.add(t);
    const r = await t.ask(unknown);
    if (!r.ok) {
      if (r.error.code === "cancelled") return { ok: true, value: false };
      if (r.error.code !== "query_refused") return r;
      t.refused = r.error.message;
      return { ok: true, value: true };
    }
    for (const row of r.value.rows)
      if (row.answer === "ignored") t.ignored.add(row.wordform);
      else answered++;
    onAnswered(answered);
    return { ok: true, value: !r.value.cancelled };
  }
  let kept = 0;
  for (let i = 0; i < ranked.length && kept < max; i += QUERY_CHUNK_WORDS) {
    // Always a whole chunk: near the limit, asking only the places left would send words one by one.
    const next = ranked.slice(i, i + QUERY_CHUNK_WORDS);
    for (const t of tally.values()) {
      const r = await ask(t, next);
      if (!r.ok) return r;
      if (!r.value) return { ok: true, value: undefined };
    }
    for (const x of next) {
      if (kept >= max) break;
      if (x.t.ignored.has(x.w) || x.t.refused !== undefined) continue;
      admit.get(x.project)?.words.add(x.w);
      kept++;
    }
  }
  // A project nothing was ever sent for may refuse the query; ask it, so that it is named.
  for (const t of tally.values()) {
    if (t.seen.size > 0 || sent.has(t)) continue;
    // A refusal is of the query, so one word learns it.
    const r = await ask(t, ranked.filter((x) => x.t === t).slice(0, 1));
    if (!r.ok) return r;
    if (!r.value) return { ok: true, value: undefined };
  }
  return {
    ok: true,
    value: new Map(
      [...admit].map(([project, lane]) => {
        const refused = tally.get(project)?.refused;
        return [project, refused === undefined ? lane : { ...lane, refused }];
      }),
    ),
  };
}

/**
 * A search that, when the word limit cuts words, keeps the most frequent ones instead of the first in file order
 * (#282). `run` is one search over the same files with the extra options given (it must build its candidates afresh
 * each call). The first pass counts every word; only when it was cut, PanGloss is asked about the counted words in
 * order of frequency until `maxWordforms` of them are words it does not ignore, and a second pass reads the files
 * again for those. So the common case costs one pass and the capped one costs two. A cancel while choosing, or a
 * second pass stopped before it covered what the first did, gives the first's answer, marked stopped.
 * `onProgress` is told of the words answered while choosing.
 */
export async function searchMostFrequent(
  run: (extra: Pick<StreamOptions, "tally" | "admit">) => Promise<Result<WorkspaceOutcome>>,
  maxWordforms: number = DEFAULT_SEARCH_LIMITS.maxWordforms,
  onProgress?: (p: StreamProgress) => void,
): Promise<Result<WorkspaceOutcome>> {
  const tally = new Map<string | undefined, LaneTally>();
  const first = await run({ tally });
  if (!first.ok || first.value.truncated === 0 || first.value.coverage.stopped) return first;
  const { files, wordforms, counts, prescreened, coverage } = first.value;
  const top = await mostFrequent(tally, maxWordforms, (more) =>
    onProgress?.({
      files,
      wordforms: coverage.words.total,
      searched: wordforms + more,
      confirmed: counts.confirmed,
      prescreened: prescreened ?? 0,
    }),
  );
  if (!top.ok) return top;
  // Every file was read by the first pass; not every word was searched.
  const stopped = {
    ok: true as const,
    value: { ...first.value, coverage: { ...coverage, stopped: { unreadFiles: false } } },
  };
  if (!top.value) return stopped;
  const second = await run({ admit: top.value });
  return second.ok && second.value.coverage.stopped && second.value.wordforms < wordforms
    ? stopped
    : second;
}
