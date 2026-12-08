import type { PanGlossEngine } from "./engine.ts";
import type {
  AnalyzeOptions,
  EngineState,
  EntryCard,
  Query,
  Result,
  ScreenRow,
  SearchHit,
  WordAnalysis,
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
  busy: number;
  idleTimer: unknown;
  grammarId: string | undefined;
  unsubscribe: () => void;
}

const fail = <T>(code: string, message: string): Result<T> => ({
  ok: false,
  error: { code, message },
});

/**
 * One engine per project (so per grammar), started on first use. At most `maxLoaded` are resident:
 * starting another stops the least recently used one that is not mid-request. An engine idle for
 * `idleMs` is stopped. A request that arrives while its engine is starting or being stopped waits and
 * gets a fresh one instead of failing. A crashed engine restarts on its next request (ServeEngine does it).
 */
export class EnginePool {
  readonly #opts: Required<Omit<EnginePoolOptions, "clock">> & { clock: PoolClock };
  // Insertion order is recency: touching an entry moves it to the end.
  readonly #entries = new Map<string, Entry>();
  readonly #handles = new Map<string, PanGlossEngine>();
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
    };
    if (this.#opts.maxLoaded < 1) throw new Error("maxLoaded must be at least 1");
  }

  /** The engine for one project. Cheap: nothing starts until its first call. */
  engine(project: string): PanGlossEngine {
    let h = this.#handles.get(project);
    if (!h) {
      h = new PooledEngine(this, project);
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
    entry.busy++;
    this.#cancelIdle(entry);
    try {
      return await fn(entry.engine);
    } finally {
      entry.busy--;
      this.#noteGrammar(entry);
      this.#touch(entry);
    }
  }

  async #ensure(project: string): Promise<Result<Entry>> {
    for (;;) {
      if (this.#disposed) return fail("disposed", "the engine pool was disposed");
      const found = this.#entries.get(project);
      if (found?.stopping) {
        await found.stopping;
        continue;
      }
      const entry = found ?? (await this.#start(project));
      if (this.#disposed) return fail("disposed", "the engine pool was disposed");
      if (entry.stopping) continue;
      if (entry.starting) {
        const loaded = await entry.starting;
        if (!loaded.ok) {
          // Forget the failed start so the next request tries again from scratch.
          if (this.#entries.get(project) === entry) await this.#stop(entry);
          return loaded;
        }
        if (entry.stopping) continue;
      }
      this.#noteGrammar(entry);
      this.#touch(entry);
      return { ok: true, value: entry };
    }
  }

  async #start(project: string): Promise<Entry> {
    const run = this.#admit.then(async () => {
      // Another caller may have started it while this one queued for admission.
      const again = this.#entries.get(project);
      if (again && !again.stopping) return again;
      await this.#makeRoom();
      const existing = this.#entries.get(project);
      if (existing && !existing.stopping) return existing;
      const engine = this.#opts.create(project);
      const entry: Entry = {
        project,
        engine,
        starting: undefined,
        stopping: undefined,
        busy: 0,
        idleTimer: undefined,
        grammarId: undefined,
        unsubscribe: engine.onStateChange((s) => this.#emit(project, s)),
      };
      entry.starting = engine.loadProject(project).then((r) => {
        entry.starting = undefined;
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
      const victim = all.find((e) => !e.stopping && e.busy === 0);
      if (victim) {
        await this.#stop(victim);
        continue;
      }
      const stopping = all.filter((e) => e.stopping);
      // Everything left is mid-request: go over the limit rather than cut a request off.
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
      } finally {
        if (this.#entries.get(entry.project) === entry) this.#entries.delete(entry.project);
        this.#emit(entry.project, { kind: "idle" });
      }
    })();
    return entry.stopping;
  }

  #noteGrammar(entry: Entry): void {
    const s = entry.engine.state;
    if (s.kind === "ready" && s.grammar) entry.grammarId = s.grammar.grammarId;
  }

  #touch(entry: Entry): void {
    if (entry.stopping || this.#entries.get(entry.project) !== entry) return;
    this.#entries.delete(entry.project);
    this.#entries.set(entry.project, entry);
    this.#cancelIdle(entry);
    if (entry.busy > 0 || this.#disposed) return;
    entry.idleTimer = this.#opts.clock.setTimeout(() => {
      entry.idleTimer = undefined;
      if (entry.busy === 0) void this.#stop(entry);
    }, this.#opts.idleMs);
  }

  #cancelIdle(entry: Entry): void {
    if (entry.idleTimer !== undefined) this.#opts.clock.clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }

  /** Stops one project's engine. A later request starts it again. */
  async release(project: string): Promise<void> {
    const entry = this.#entries.get(project);
    if (entry) await this.#stop(entry);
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

  screen(words: string[]): Promise<Result<ScreenRow[]>> {
    return this.#pool.use(this.#project, (e) => e.screen(words));
  }

  search(query: Query): Promise<Result<SearchHit[]>> {
    return this.#pool.use(this.#project, (e) => e.search(query));
  }

  entry(id: string): Promise<Result<EntryCard>> {
    return this.#pool.use(this.#project, (e) => e.entry(id));
  }

  dispose(): Promise<void> {
    return this.#pool.release(this.#project);
  }
}

/** What the router is asked for. */
export interface RouteRequest {
  project: string;
  /**
   * The language of the span being analysed. Unused until grammar choice by language lands.
   * TODO(johnml1135/vern#20): choose the grammar from this; until then the project decides.
   */
  language?: string;
}

export type EngineRouter = (req: RouteRequest) => PanGlossEngine;

/** The router: one engine per project, from the pool. */
export function createRouter(pool: EnginePool): EngineRouter {
  // TODO(johnml1135/vern#20): map (project, language) to the grammar's project here.
  return (req) => pool.engine(req.project);
}
