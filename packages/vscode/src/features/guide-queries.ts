// Host side of the Guide's live `motif-query` blocks (#14): runs each block's `run:` line through the search path of #11
// (searchFilesRouted over PanGlossEngine.screen) over the workspace files. Read only; nothing here writes a Guide
// or a project, and an engine that is not already loaded is never started. No `vscode` import.
import {
  type CatalogProject,
  type FileOmissions,
  type LanguageSources,
  queryOfRunLine,
  type Result,
  type SourceFile,
  searchFilesRouted,
  type WorkspaceDeps,
  type WorkspaceOutcome,
} from "@vern/engine";
import type { CodeExtractors } from "@vern/extract";
import { type FwmdDocument, fenceValues, isGuideFile } from "@vern/fwmd";
import type { GuideQueryHit, GuideQueryOutcome, GuideQueryResult } from "@vern/ui/host";
import { projectFor } from "./guide-routing.ts";

/** Hits listed per block; the counts still cover them all. */
export const MAX_QUERY_HITS = 20;
/** Parses a Guide's live query spends at most; the search view parses every survivor (#221). */
export const GUIDE_MAX_CONFIRM = 500;

/** Queries run per Guide; a long Guide must not start a search per block on every edit. */
export const MAX_QUERIES = 8;

export interface QueryCorpus {
  files: SourceFile[];
  omitted: FileOmissions;
  sources(file: SourceFile): LanguageSources;
  /** Code extractors for source files, as the search view uses them. */
  code?: CodeExtractors;
}

export interface GuideQueryDeps {
  /** The projects the Guide may route to (the open project, then `vern.grammarProjects`); empty when none is open. */
  catalog: readonly CatalogProject[];
  defaultProject?: string | undefined;
  /** A project's search deps only when its engine is already loaded, never one that is started, downloaded or prompted for. */
  loadedDeps(project: string): WorkspaceDeps | undefined;
  /** The workspace's searchable files; read at most once per run, and only when a block can run. */
  corpus(signal: AbortSignal): Promise<QueryCorpus | undefined>;
  signal: AbortSignal;
}

const failure = (
  block: number,
  query: string | undefined,
  error: { code: string; message: string },
): GuideQueryResult => ({
  block,
  ...(query ? { query } : {}),
  state: error.code === "query_refused" ? "refused" : "error",
  code: error.code,
  message: error.message,
});

function summarise(
  project: string,
  o: WorkspaceOutcome,
): Extract<GuideQueryOutcome, { state: "done" }> {
  const listed: GuideQueryHit[] = o.hits.slice(0, MAX_QUERY_HITS).map((h) => ({
    wordform: h.wordform,
    answer: h.answer,
    ...(h.reason ? { reason: h.reason } : {}),
    occurrences: h.occurrenceCount,
    ...(h.occurrences[0] ? { first: h.occurrences[0] } : {}),
  }));
  return {
    state: "done",
    counts: o.counts,
    hits: listed,
    hitsOmitted: Math.max(0, o.hits.length - listed.length),
    project,
    files: o.files,
    wordforms: o.wordforms,
    truncated: o.truncated,
    readErrors: o.readErrors.length,
  };
}

const norm = (p: string) =>
  p
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "")
    .replace(/\/+$/, "");

/** A workspace glob as a regex: a double star crosses folders (and may match none), a star or `?` stays in one. */
function globRe(glob: string): RegExp {
  const g = norm(glob);
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i] as string;
    if (c === "*" && g[i + 1] === "*") {
      const slash = g[i + 2] === "/";
      re += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/**
 * The files a block searches: with `--in corpus:<paths>` those a path names (a file, a folder, or a glob with `*`,
 * `**`, `?`, workspace-relative), else the whole workspace. A Guide working copy (`.fw.md`) is documentation, never
 * corpus: its own words, including the query it shows, would answer itself.
 */
export function searched(files: SourceFile[], paths: readonly string[] | undefined): SourceFile[] {
  const own = files.filter((f) => !isGuideFile(f.path));
  if (!paths) return own;
  const tests = paths.map((p) => {
    const n = norm(p);
    const re = globRe(n);
    return (f: string) => f === n || f.startsWith(`${n}/`) || re.test(f);
  });
  return own.filter((f) => tests.some((t) => t(norm(f.path))));
}

/**
 * Runs every `motif-query` block of a Guide. The block's language is the Guide's vernacular (a block has no word line),
 * routed with `chooseGrammar` like the interlinear checks (#95): no project for it is `no-grammar`, never the open
 * project's grammar by default. Run lines vern cannot compile are errors by name, found before any engine is touched.
 */
export async function runGuideQueries(
  doc: FwmdDocument,
  deps: GuideQueryDeps,
): Promise<GuideQueryResult[]> {
  const results = await runBlocks(doc, deps);
  // Keys Motif reads that vern does not: said out loud, never dropped quietly (`title` is the card's name, `id` its label).
  return results.map((r) => {
    const b = doc.blocks[r.block];
    const ignored =
      b?.kind === "fence" ? IGNORED.filter((k) => b.entries.some((e) => e.key === k)) : [];
    return ignored.length > 0 ? { ...r, ignored } : r;
  });
}

const IGNORED = ["expect", "columns", "sort"];

async function runBlocks(doc: FwmdDocument, deps: GuideQueryDeps): Promise<GuideQueryResult[]> {
  const out: GuideQueryResult[] = [];
  let corpus: Promise<QueryCorpus | undefined> | undefined;
  let ran = 0;
  for (const [block, b] of doc.blocks.entries()) {
    if (b.kind !== "fence" || b.fence !== "motif-query") continue;
    if (deps.signal.aborted) return out;
    const run = fenceValues(b, "run")[0];
    if (run === undefined || run.trim() === "") {
      out.push(
        failure(block, undefined, { code: "bad_request", message: "the block has no run: line" }),
      );
      continue;
    }
    const parsed = queryOfRunLine(run);
    if (!parsed.ok) {
      out.push(failure(block, undefined, parsed.error));
      continue;
    }
    const text = { value: parsed.value.where };
    const query = { value: parsed.value.query };
    if (deps.catalog.length === 0) {
      out.push({ block, query: text.value, state: "not-loaded", reason: "no-project" });
      continue;
    }
    const project = projectFor([doc.vernacular], deps.catalog, deps.defaultProject);
    if (!project) {
      out.push({ block, query: text.value, state: "not-loaded", reason: "no-grammar" });
      continue;
    }
    const search = deps.loadedDeps(project);
    if (!search) {
      out.push({
        block,
        query: text.value,
        state: "not-loaded",
        reason: "engine-not-loaded",
        project,
      });
      continue;
    }
    if (ran >= MAX_QUERIES) {
      out.push({
        block,
        query: text.value,
        state: "skipped",
        message: `Only the first ${MAX_QUERIES} queries of a Guide are run.`,
      });
      continue;
    }
    ran++;
    corpus ??= deps.corpus(deps.signal);
    const c = await corpus;
    // A corpus read cut short by a workspace change is partial: this run is discarded, never answered from it.
    if (deps.signal.aborted) return out;
    if (!c) {
      out.push({ block, query: text.value, state: "not-loaded", reason: "no-project", project });
      continue;
    }
    // Only the chosen project is in the catalog: spans in another language are skipped, never sent elsewhere.
    const only = deps.catalog.filter((p) => p.project === project);
    const r: Result<WorkspaceOutcome> = await searchFilesRouted(
      {
        catalog: only,
        defaultProject: project,
        sources: c.sources,
        depsFor: async () => ({ ok: true, value: search }),
      },
      query.value,
      searched(c.files, parsed.value.paths),
      {
        signal: deps.signal,
        omitted: c.omitted,
        // A Guide runs its queries on every edit: the parses are capped here, and the rest stay Maybe.
        limits: { maxConfirm: GUIDE_MAX_CONFIRM },
        ...(c.code ? { code: c.code } : {}),
      },
    );
    if (!r.ok) {
      if (r.error.code === "cancelled") return out;
      out.push(failure(block, text.value, r.error));
      continue;
    }
    out.push({ block, query: text.value, ...summarise(project, r.value) });
  }
  return out;
}

export type QueryRunDeps = Omit<GuideQueryDeps, "signal">;

interface Slot {
  revision: number;
  generation: number;
  abort: AbortController;
  /** Callers still waiting on the run. The run stops when none is left. */
  holders: number;
  done: Promise<GuideQueryResult[] | undefined>;
}

/**
 * One run per working copy at a time. The preview and the Problems panel ask for the same revision; they share its
 * run instead of searching twice. A newer revision aborts the older run (its callers get `undefined`), and
 * `invalidate` forgets finished runs when an engine or project changed, so the next ask runs again.
 */
export class GuideQueryRuns {
  readonly #slots = new Map<string, Slot>();
  #generation = 0;
  #corpus: { done: Promise<QueryCorpus | undefined>; abort: AbortController } | undefined;

  /**
   * The workspace files, read once and reused by every run until `workspaceChanged`: a preview reload or a Problems
   * refresh after an edit to the Guide must not list, read and extract every file again. The read has its own
   * signal, so a run that is superseded does not leave a half-read corpus for the next one.
   */
  #corpusFor(read: QueryRunDeps["corpus"]): Promise<QueryCorpus | undefined> {
    if (!this.#corpus) {
      const abort = new AbortController();
      const done = read(abort.signal);
      this.#corpus = { done, abort };
      // A failed read is not kept: the next run tries again.
      done.catch(() => {
        if (this.#corpus?.done === done) this.#corpus = undefined;
      });
    }
    return this.#corpus.done;
  }

  /** A workspace file was created, changed or deleted, or the language settings changed: the next run reads the files again. */
  workspaceChanged(): void {
    this.#corpus?.abort.abort();
    this.#corpus = undefined;
    // A run in flight may hold a half-read corpus: it is discarded (its callers get `undefined`), and a finished
    // run no longer answers for the files as they are now, so the next ask runs again.
    this.#generation++;
    for (const s of this.#slots.values()) s.abort.abort();
  }

  /**
   * Every caller gives the `signal` of its scope (the document's, an edit or a close; the preview's panel) and leaves the
   * run when it aborts; the run itself stops only when every caller has left, so the preview going away does not cancel
   * the Problems panel's search, and no run outlives all the callers that wanted it.
   */
  run(
    uri: string,
    revision: number,
    doc: FwmdDocument,
    deps: QueryRunDeps,
    signal: AbortSignal,
  ): Promise<GuideQueryResult[] | undefined> {
    const have = this.#slots.get(uri);
    if (
      have?.revision === revision &&
      have.generation === this.#generation &&
      !have.abort.signal.aborted
    ) {
      this.#hold(have, signal);
      return have.done;
    }
    have?.abort.abort();
    const abort = new AbortController();
    const done = runGuideQueries(doc, {
      ...deps,
      corpus: () => this.#corpusFor(deps.corpus),
      signal: abort.signal,
    }).then(
      (r) => (abort.signal.aborted ? undefined : r),
      (e: unknown) => {
        // A thrown search is reported as a result, never swallowed or left as an unhandled rejection.
        if (abort.signal.aborted) return undefined;
        const message = e instanceof Error ? e.message : String(e);
        return doc.blocks.flatMap((b, block): GuideQueryResult[] =>
          b.kind === "fence" && b.fence === "motif-query"
            ? [{ block, state: "error", code: "search_failed", message }]
            : [],
        );
      },
    );
    const slot: Slot = { revision, generation: this.#generation, abort, holders: 0, done };
    this.#slots.set(uri, slot);
    this.#hold(slot, signal);
    return done;
  }

  #hold(slot: Slot, signal: AbortSignal): void {
    const leave = () => {
      if (--slot.holders <= 0) slot.abort.abort();
    };
    slot.holders++;
    if (signal.aborted) leave();
    else signal.addEventListener("abort", leave, { once: true });
  }

  invalidate(): void {
    this.workspaceChanged();
    for (const s of this.#slots.values()) s.abort.abort();
    this.#slots.clear();
  }

  forget(uri: string): void {
    this.#slots.get(uri)?.abort.abort();
    this.#slots.delete(uri);
  }
}

/** What the previewed working copy is, as `guide.current` last sent it. */
export interface QueriedWorkingCopy {
  document: FwmdDocument;
  revision: number;
  uri: string;
}

/**
 * The host's `guide.queries`: answers only for the working copy and revision the view rendered, runs nothing when the
 * Guide has no `motif-query` block, and stops (returns undefined) when the buffer moves on during the run.
 */
export async function guideQueriesReply(
  req: { revision: number; uri: string },
  shown: QueriedWorkingCopy | undefined,
  live: () => { uri: string; version: number } | undefined,
  runs: GuideQueryRuns,
  deps: QueryRunDeps,
  /** The preview's scope: its panel closing, or the document moving on, stops the run if no other caller wants it. */
  signal: AbortSignal,
  /** Which run to share: the editor and the preview read a Guide the same way, so one document is one run. */
  key: string,
): Promise<{ revision: number; uri: string; queries: GuideQueryResult[] } | undefined> {
  const same = () => {
    const l = live();
    return (
      shown !== undefined &&
      l?.version === req.revision &&
      l.uri === req.uri &&
      shown.revision === req.revision &&
      shown.uri === req.uri
    );
  };
  if (!shown || !same()) return undefined;
  if (!shown.document.blocks.some((b) => b.kind === "fence" && b.fence === "motif-query"))
    return { revision: req.revision, uri: req.uri, queries: [] };
  const queries = await runs.run(key, req.revision, shown.document, deps, signal);
  return queries && same() ? { revision: req.revision, uri: req.uri, queries } : undefined;
}

/** What the preview's reads and searches stop with: its panel closing, or the document moving on (an edit, a close). */
export function scopeOfPreview(
  doc: { scope(extra: AbortSignal): AbortSignal } | undefined,
  panel: AbortSignal,
): AbortSignal {
  return doc ? doc.scope(panel) : panel;
}
