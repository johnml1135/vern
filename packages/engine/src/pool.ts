import { CachingEngine } from "./caching-engine.ts";
import { callCheckStamped, type PanGlossEngine, type SentLexicon } from "./engine.ts";
import { fail } from "./internal/util.ts";
import { type CatalogProject, chooseGrammar } from "./language/grammar.ts";
import type { ClassSignature, LexiconDocument } from "./roots/types.ts";
import type {
  AnalyzeOptions,
  CheckOptions,
  CheckReply,
  CheckVerdict,
  ClassifyOptions,
  ClassifyOutcome,
  DocumentStatsOutcome,
  DocumentStatsRequest,
  EngineState,
  GenerateOutcome,
  GenerateRequest,
  InventoryOutcome,
  KeyboardCostTable,
  KeyboardCostTableRequest,
  LexiconEntryOptions,
  LexiconEntryOutcome,
  LexiconReport,
  LexiconSearchOptions,
  LexiconSearchOutcome,
  LexiconSuppliedRootsOptions,
  LexiconSuppliedRootsOutcome,
  ReadingsOptions,
  RequestOptions,
  Result,
  ScreenObject,
  ScreenOptions,
  ScreenResult,
  SegmentRequest,
  SegmentResult,
  StemPreview,
  StemsOptions,
  StemsOutcome,
  SuggestOptions,
  SuggestOutcome,
  TemplatesOptions,
  TemplatesOutcome,
  TextPolicyOutcome,
  TextPolicyPatchRequest,
  TextPolicyRequest,
  WordAnalysis,
  WordListsPatchRequest,
  WordListsReport,
  WordListsRequest,
  WordReadings,
} from "./types.ts";

/** Timers and time, injected so tests do not wait. */
export interface PoolClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: PoolClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

export interface EnginePoolOptions {
  /** Makes one unloaded engine; the pool calls `loadProject` on it. */
  create: (project: string) => PanGlossEngine;
  /** Most engines loaded at once; the least recently used idle one is stopped to make room. Default 2 (L22). */
  maxLoaded?: number;
  /** An engine unused for this long is stopped. Default 10 minutes (L22). */
  idleMs?: number;
  clock?: PoolClock;
  /** Receives a line when stopping an engine fails (the stop itself still completes). */
  onLog?: (line: string) => void;
}

export const DEFAULT_MAX_LOADED = 2;
export const DEFAULT_IDLE_MS = 10 * 60 * 1000;

export interface LoadedGrammar {
  project: string;
  /** From serve `ready`; absent until the first start completes or when the build does not send it. */
  grammarId?: string;
}

interface Entry {
  project: string;
  engine: PanGlossEngine;
  starting: Promise<Result<void>> | undefined;
  stopping: Promise<void> | undefined;
  /** Requests holding this engine: counted before any await, so a start with waiters is never evicted. */
  claims: number;
  /** The start failed; every waiter gets that error instead of retrying. */
  failed: boolean;
  idleTimer: unknown;
  grammarId: string | undefined;
  unsubscribe: () => void;
}

/**
 * One engine per project (so per grammar), started on first use. At most `maxLoaded` are resident:
 * starting another stops the least recently used one that no request holds. If every resident engine is
 * held (starting or mid-request), the pool goes over the limit until one is free rather than cut a request off. An engine idle for
 * `idleMs` is stopped. A request that arrives while its engine is starting or being stopped waits and
 * gets a fresh one instead of failing. A crashed engine restarts on its next request (ServeEngine does it).
 */
export class EnginePool {
  readonly #opts: Required<Omit<EnginePoolOptions, "clock" | "onLog">> & {
    clock: PoolClock;
    onLog?: (line: string) => void;
  };
  // Insertion order is recency: touching an entry moves it to the end.
  readonly #entries = new Map<string, Entry>();
  readonly #handles = new Map<string, CachingEngine>();
  readonly #listeners = new Map<string, Set<(s: EngineState) => void>>();
  // Admission is one at a time so two starts cannot both pass the limit check.
  #admit: Promise<unknown> = Promise.resolve();
  #disposed = false;

  constructor(opts: EnginePoolOptions) {
    this.#opts = {
      create: opts.create,
      maxLoaded: opts.maxLoaded ?? DEFAULT_MAX_LOADED,
      idleMs: opts.idleMs ?? DEFAULT_IDLE_MS,
      clock: opts.clock ?? systemClock,
      onLog: opts.onLog,
    };
    if (this.#opts.maxLoaded < 1) throw new Error("maxLoaded must be at least 1");
  }

  /** The engine for one project. Cheap: nothing starts until its first call. */
  engine(project: string): CachingEngine {
    let h = this.#handles.get(project);
    if (!h) {
      // The in-session memo sits on the handle, outside the serve it follows, so every consumer
      // (panel, hover, search) gets analyze, peek and grammar from the same place (#74).
      h = new CachingEngine(new PooledEngine(this, project));
      this.#handles.set(project, h);
    }
    return h;
  }

  /** Projects currently resident, least recently used first, with the grammar each one reported. */
  loaded(): LoadedGrammar[] {
    return [...this.#entries.values()]
      .filter((e) => !e.stopping)
      .map((e) => ({ project: e.project, ...(e.grammarId ? { grammarId: e.grammarId } : {}) }));
  }

  /** The grammarId a project's serve reported in `ready`, while it is resident. */
  grammarId(project: string): string | undefined {
    return this.#entries.get(project)?.grammarId;
  }

  /** The engine of a project the pool holds now, without starting or touching it. */
  resident(project: string): PanGlossEngine | undefined {
    return this.#entries.get(project)?.engine;
  }

  /** True when the project has a ready, non-stopping resident engine. */
  isReadyAndActive(project: string): boolean {
    const entry = this.#entries.get(project);
    return entry !== undefined && !entry.stopping && entry.engine.state.kind === "ready";
  }

  stateOf(project: string): EngineState {
    return this.#entries.get(project)?.engine.state ?? { kind: "idle" };
  }

  onStateChange(project: string, l: (s: EngineState) => void): () => void {
    const set = this.#listeners.get(project) ?? new Set<(s: EngineState) => void>();
    this.#listeners.set(project, set);
    set.add(l);
    return () => set.delete(l);
  }

  #emit(project: string, s: EngineState): void {
    for (const l of this.#listeners.get(project) ?? []) l(s);
  }

  /** Runs `fn` on the project's engine once it is loaded. */
  async use<T>(project: string, fn: (e: PanGlossEngine) => Promise<Result<T>>): Promise<Result<T>> {
    const ready = await this.#ensure(project);
    if (!ready.ok) return ready;
    const entry = ready.value;
    try {
      return await fn(entry.engine);
    } finally {
      this.#unclaim(entry);
    }
  }

  /** Returns the entry with one claim held for the caller; the caller must `#unclaim` it. */
  async #ensure(project: string): Promise<Result<Entry>> {
    for (;;) {
      if (this.#disposed) return fail("disposed", "the engine pool was disposed");
      const found = this.#entries.get(project);
      if (found?.stopping) {
        await found.stopping;
        continue;
      }
      let entry: Entry;
      if (found) {
        this.#claim(found);
        entry = found;
      } else {
        entry = await this.#start(project);
      }
      if (entry.starting) {
        const loaded = await entry.starting;
        if (!loaded.ok) {
          this.#unclaim(entry);
          // Forget the failed start so the next request tries again from scratch.
          if (this.#entries.get(project) === entry) await this.#stop(entry);
          if (entry.failed) return loaded;
          continue;
        }
      }
      if (entry.stopping) {
        // Stopped while it started (release or dispose); retry against a fresh engine.
        this.#unclaim(entry);
        continue;
      }
      this.#noteGrammar(entry);
      return { ok: true, value: entry };
    }
  }

  async #start(project: string): Promise<Entry> {
    const run = this.#admit.then(async () => {
      // Another caller may have started it while this one queued for admission.
      const again = this.#entries.get(project);
      if (again && !again.stopping) {
        this.#claim(again);
        return again;
      }
      await this.#makeRoom();
      const existing = this.#entries.get(project);
      if (existing && !existing.stopping) {
        this.#claim(existing);
        return existing;
      }
      const engine = this.#opts.create(project);
      const entry: Entry = {
        project,
        engine,
        starting: undefined,
        stopping: undefined,
        claims: 1,
        failed: false,
        idleTimer: undefined,
        grammarId: undefined,
        unsubscribe: engine.onStateChange((s) => this.#emit(project, s)),
      };
      entry.starting = engine.loadProject(project).then((r) => {
        entry.starting = undefined;
        entry.failed = !r.ok;
        return r;
      });
      this.#entries.set(project, entry);
      return entry;
    });
    this.#admit = run.catch(() => undefined);
    return run;
  }

  async #makeRoom(): Promise<void> {
    while (this.#entries.size >= this.#opts.maxLoaded) {
      const all = [...this.#entries.values()];
      const victim = all.find((e) => !e.stopping && e.claims === 0);
      if (victim) {
        await this.#stop(victim);
        continue;
      }
      const stopping = all.filter((e) => e.stopping);
      // Everything left is held by a request: go over the limit rather than cut one off.
      if (stopping.length === 0) return;
      await Promise.all(stopping.map((e) => e.stopping));
    }
  }

  #stop(entry: Entry): Promise<void> {
    if (entry.stopping) return entry.stopping;
    this.#cancelIdle(entry);
    entry.stopping = (async () => {
      entry.unsubscribe();
      try {
        await entry.engine.dispose();
      } catch (e) {
        // A failed dispose must not fail the request that caused the stop; the entry is dropped anyway.
        this.#opts.onLog?.(`stopping ${entry.project}: dispose failed: ${String(e)}`);
      } finally {
        if (this.#entries.get(entry.project) === entry) this.#entries.delete(entry.project);
        // The memo belongs to the serve's grammar; a stopped serve's answers only pin memory.
        this.#handles.get(entry.project)?.clear();
        this.#emit(entry.project, { kind: "idle" });
      }
    })();
    return entry.stopping;
  }

  #noteGrammar(entry: Entry): void {
    const s = entry.engine.state;
    if (s.kind === "ready" && s.grammar) entry.grammarId = s.grammar.grammarId;
  }

  #claim(entry: Entry): void {
    entry.claims++;
    this.#cancelIdle(entry);
    this.#touch(entry);
  }

  #unclaim(entry: Entry): void {
    entry.claims--;
    this.#noteGrammar(entry);
    this.#touch(entry);
  }

  #touch(entry: Entry): void {
    if (entry.stopping || this.#entries.get(entry.project) !== entry) return;
    this.#entries.delete(entry.project);
    this.#entries.set(entry.project, entry);
    this.#cancelIdle(entry);
    if (entry.claims > 0 || this.#disposed) return;
    entry.idleTimer = this.#opts.clock.setTimeout(() => {
      entry.idleTimer = undefined;
      if (entry.claims === 0) void this.#stop(entry);
    }, this.#opts.idleMs);
  }

  #cancelIdle(entry: Entry): void {
    if (entry.idleTimer !== undefined) this.#opts.clock.clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }

  /** Stops one project's engine and forgets its handle (the project is replaced or no longer configured). A later request starts it again. */
  async release(project: string): Promise<void> {
    const entry = this.#entries.get(project);
    if (entry) await this.#stop(entry);
    this.#handles.delete(project);
  }

  /** Stops every engine; later requests fail with `disposed`. */
  async dispose(): Promise<void> {
    this.#disposed = true;
    await this.#admit;
    await Promise.all([...this.#entries.values()].map((e) => this.#stop(e)));
  }
}

/** The `PanGlossEngine` the router hands out for one project. It follows the pool's lifecycle. */
class PooledEngine implements PanGlossEngine {
  readonly #pool: EnginePool;
  readonly #project: string;

  constructor(pool: EnginePool, project: string) {
    this.#pool = pool;
    this.#project = project;
  }

  get state(): EngineState {
    return this.#pool.stateOf(this.#project);
  }

  onStateChange(listener: (state: EngineState) => void): () => void {
    return this.#pool.onStateChange(this.#project, listener);
  }

  /** Starts the project's serve now (otherwise the first request does). Another path is refused. */
  async loadProject(path: string): Promise<Result<void>> {
    if (path !== this.#project) {
      return fail("bad_request", `this engine serves ${this.#project}, not ${path}`);
    }
    return this.#pool.use(this.#project, async () => ({ ok: true, value: undefined }));
  }

  analyze(word: string, opts?: AnalyzeOptions): Promise<Result<WordAnalysis>> {
    return this.#pool.use(this.#project, (e) => e.analyze(word, opts));
  }

  readings(word: string, opts?: ReadingsOptions): Promise<Result<WordReadings>> {
    return this.#pool.use(this.#project, (e) => e.readings(word, opts));
  }

  screen(
    objects: ScreenObject[],
    words: string[],
    opts?: ScreenOptions,
  ): Promise<Result<ScreenResult>> {
    return this.#pool.use(this.#project, (e) => e.screen(objects, words, opts));
  }

  check(words: string[], opts?: CheckOptions): Promise<Result<CheckVerdict[]>> {
    return this.#pool.use(this.#project, (e) => e.check(words, opts));
  }

  checkStamped(words: string[], opts?: CheckOptions): Promise<Result<CheckReply>> {
    return this.#pool.use(this.#project, (e) => callCheckStamped(e, words, opts));
  }

  classify(words: string[], opts?: ClassifyOptions): Promise<Result<ClassifyOutcome>> {
    return this.#pool.use(this.#project, (e) =>
      e.classify
        ? e.classify(words, opts)
        : Promise.resolve(fail("unsupported_op", "this engine has no classify")),
    );
  }

  suggest(word: string, opts?: SuggestOptions): Promise<Result<SuggestOutcome>> {
    return this.#pool.use(this.#project, (e) => e.suggest(word, opts));
  }

  segment<R extends SegmentRequest>(
    request: R,
    opts?: RequestOptions,
  ): Promise<Result<SegmentResult<R>>> {
    return this.#pool.use(this.#project, (e) => e.segment(request, opts));
  }

  stems(words: string[], opts?: StemsOptions): Promise<Result<StemsOutcome>> {
    return this.#pool.use(this.#project, (e) => e.stems(words, opts));
  }

  stemPreview(
    word: string,
    stem: string,
    cls: ClassSignature,
    opts?: RequestOptions,
  ): Promise<Result<StemPreview>> {
    return this.#pool.use(this.#project, (e) => e.stemPreview(word, stem, cls, opts));
  }

  inventory(opts?: RequestOptions): Promise<Result<InventoryOutcome>> {
    return this.#pool.use(this.#project, (e) => e.inventory(opts));
  }

  lexicon(doc: LexiconDocument, opts?: RequestOptions): Promise<Result<LexiconReport>> {
    return this.#pool.use(this.#project, (e) => e.lexicon(doc, opts));
  }

  lexiconEntry(opts?: LexiconEntryOptions): Promise<Result<LexiconEntryOutcome>> {
    return this.#pool.use(this.#project, (e) =>
      e.lexiconEntry
        ? e.lexiconEntry(opts)
        : Promise.resolve(fail("unsupported_op", "this engine has no lexiconEntry")),
    );
  }

  lexiconSuppliedRoots(
    opts?: LexiconSuppliedRootsOptions,
  ): Promise<Result<LexiconSuppliedRootsOutcome>> {
    return this.#pool.use(this.#project, (e) =>
      e.lexiconSuppliedRoots
        ? e.lexiconSuppliedRoots(opts)
        : Promise.resolve(fail("unsupported_op", "this engine has no lexiconSuppliedRoots")),
    );
  }

  lexiconSearch(query: string, opts?: LexiconSearchOptions): Promise<Result<LexiconSearchOutcome>> {
    return this.#pool.use(this.#project, (e) =>
      e.lexiconSearch
        ? e.lexiconSearch(query, opts)
        : Promise.resolve(fail("unsupported_op", "this engine has no lexiconSearch")),
    );
  }

  templates(pos?: string, opts?: TemplatesOptions): Promise<Result<TemplatesOutcome>> {
    return this.#pool.use(this.#project, (e) =>
      e.templates
        ? e.templates(pos, opts)
        : Promise.resolve(fail("unsupported_op", "this engine has no templates")),
    );
  }

  generate(req: GenerateRequest, opts?: RequestOptions): Promise<Result<GenerateOutcome>> {
    return this.#pool.use(this.#project, (e) =>
      e.generate
        ? e.generate(req, opts)
        : Promise.resolve(fail("unsupported_op", "this engine has no generate")),
    );
  }

  keyboardCostTable(
    request: KeyboardCostTableRequest,
    opts?: RequestOptions,
  ): Promise<Result<KeyboardCostTable>> {
    return this.#pool.use(this.#project, (e) =>
      e.keyboardCostTable
        ? e.keyboardCostTable(request, opts)
        : Promise.resolve(fail("unsupported_op", "this engine has no keyboardCostTable")),
    );
  }

  sentLexicon(): SentLexicon | undefined {
    return this.#pool.resident(this.#project)?.sentLexicon?.();
  }

  acceptedWordList(language: string): string | undefined {
    return this.#pool.resident(this.#project)?.acceptedWordList?.(language);
  }

  wordLists(request: WordListsRequest, opts?: RequestOptions): Promise<Result<WordListsReport>> {
    return this.#pool.use(this.#project, (e) =>
      e.wordLists
        ? e.wordLists(request, opts)
        : Promise.resolve(fail("unsupported_op", "this engine has no wordLists")),
    );
  }

  patchWordLists(
    request: WordListsPatchRequest,
    opts?: RequestOptions,
  ): Promise<Result<WordListsReport>> {
    return this.#pool.use(this.#project, (e) =>
      e.patchWordLists
        ? e.patchWordLists(request, opts)
        : e.wordLists
          ? e.wordLists({ ...request, mode: "patch" }, opts)
          : Promise.resolve(fail("unsupported_op", "this engine has no wordLists")),
    );
  }

  textPolicy(
    request: TextPolicyRequest,
    opts?: RequestOptions,
  ): Promise<Result<TextPolicyOutcome>> {
    return this.#pool.use(this.#project, (e) =>
      e.textPolicy
        ? e.textPolicy(request, opts)
        : Promise.resolve(fail("unsupported_op", "this engine has no textPolicy")),
    );
  }

  patchTextPolicy(
    request: TextPolicyPatchRequest,
    opts?: RequestOptions,
  ): Promise<Result<TextPolicyOutcome>> {
    return this.#pool.use(this.#project, (e) =>
      e.patchTextPolicy
        ? e.patchTextPolicy(request, opts)
        : e.textPolicy
          ? e.textPolicy({ ...request, mode: "patch" }, opts)
          : Promise.resolve(fail("unsupported_op", "this engine has no textPolicy")),
    );
  }

  documentStats(
    request: DocumentStatsRequest,
    opts?: RequestOptions,
  ): Promise<Result<DocumentStatsOutcome>> {
    // Closing an id on an unloaded, stopping, loading, or crashed engine must never spawn or restart serve.
    if (request.close && !this.#pool.isReadyAndActive(this.#project)) {
      return Promise.resolve({
        ok: true,
        value: {
          documentId: request.documentId,
          open: false,
          openDocs: 0,
          usedBytes: 0,
          limits: { maxBytes: 0, maxDocs: 0 },
        },
      });
    }
    return this.#pool.use(this.#project, (e) =>
      e.documentStats
        ? e.documentStats(request, opts)
        : Promise.resolve(fail("unsupported_op", "this engine has no documentStats")),
    );
  }

  dispose(): Promise<void> {
    return this.#pool.release(this.#project);
  }
}

/** What the router is asked for: a project, or the languages of a span (its primary first). */
export type RouteRequest = { project: string } | { languages: readonly string[] };

export interface EngineRouter {
  (req: { project: string }): PanGlossEngine;
  /** The engine of the project whose vernacular writing systems match the span's languages; undefined when none does (skip the span). */
  (req: { languages: readonly string[] }): PanGlossEngine | undefined;
}

export interface RouterOptions {
  /** The projects a span may go to; read per call so a reload or a setting change is seen. */
  catalog(): readonly CatalogProject[];
  /** The configured default project: takes spans with no language, and wins a tie. */
  defaultProject(): string | undefined;
}

/** The router: one engine per project, from the pool; by language it picks the project with `chooseGrammar`. */
export function createRouter(pool: EnginePool, opts?: RouterOptions): EngineRouter {
  const route = (req: RouteRequest): PanGlossEngine | undefined => {
    if ("project" in req) return pool.engine(req.project);
    const choice = opts && chooseGrammar(req.languages, opts.catalog(), opts.defaultProject());
    return choice ? pool.engine(choice.project) : undefined;
  };
  return route as EngineRouter;
}
