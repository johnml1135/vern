import { execFile } from "node:child_process";
import { resolve, sep } from "node:path";
import { promisify } from "node:util";
import {
  addedStemIds,
  type CatalogProject,
  type ConfigFileSystem,
  type ConfigLimits,
  createRouter,
  type DictionaryPack,
  describeHasDictionaryFlag,
  describeHasStemClasses,
  describeHasStemsBatch,
  type EngineError,
  EnginePool,
  type EngineRouter,
  type EngineState,
  type Lexicon,
  type LexiconDocument,
  type LoadedGrammar,
  type PanGlossEngine,
  type ReadyDiagnostic,
  type Result,
  resolveConfig,
  ServeEngine,
  type ServeEngineOptions,
  type TextPolicyRequest,
  type WordListsRequest,
  type WorkspaceDeps,
  wsInfoFromReady,
} from "@vern/engine";
import type { WsInfo } from "@vern/fieldworks/types";
import { PoolHolder } from "./pool-holder.ts";
import { poolOptions } from "./pool-settings.ts";

/** The settings a pool is built from; read once per pool. */
export interface SessionSettings {
  guess: boolean;
  maxResident: number | undefined;
  idleMinutes: number | undefined;
}

/** `pangloss --describe` parsed; undefined when it cannot be run or read, which every flag reads as no. */
async function describe(binary: string): Promise<unknown> {
  try {
    const { stdout } = await promisify(execFile)(binary, ["--describe"], {
      timeout: 15_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}

export interface EngineSessionDeps {
  /** The pangloss binary, prepared (downloaded, checked); undefined when that failed. The host shows its own failure. */
  resolveBinary(): Promise<string | undefined>;
  /** Read each time a pool is built. */
  settings(): SessionSettings;
  /** Absolute paths of the workspace folders. */
  folders(): readonly string[];
  /** The user-scope root holding `.pangloss/`. */
  userRoot: string;
  fs: ConfigFileSystem;
  /** The source path of a project's cached copy, used to find the workspace folder that owns it. */
  sourceOf(cachedPath: string): string | undefined;
  /** The projects a span may route to, and the default one (see `createRouter`). */
  catalog(): readonly CatalogProject[];
  defaultProject(): string | undefined;
  onLog(line: string): void;
  /** Some engine's state changed: repaint. */
  onChange(): void;
  /** A project's serve just became ready (the edge, not every state change). */
  onReady(project: string): void;
  /** The oldest PanGloss version Vern works with (the pin's tag without the `v`); see `ServeEngineOptions.minVersion`. */
  minVersion?: string;
  /** A serve reported a PanGloss older than `minVersion`: the sentence for the person, once per binary. */
  onTooOld?(message: string): void;
  /** Seam for tests; defaults to the real serve. */
  createEngine?(opts: ServeEngineOptions): PanGlossEngine;
  /** The dictionary packs passed to each serve at start as `--dictionary` (only to a binary whose `--describe` lists the flag). */
  dictionaries?(): readonly DictionaryPack[];
  /** The LexiconDocument (the workspace's roots file) a project's serve is handed at every start, when PanGloss lists `lexicon`. */
  lexiconOf?(project: string): LexiconDocument | undefined;
  /** What became of that resend for a project: PanGloss's refusal message (and optional structured location), or undefined when it took the roots. */
  onLexiconResent?(
    project: string,
    refusal: string | undefined,
    location?: { line: number; column?: number },
  ): void;
  /**
   * The word lists (`.pangloss/word-lists.<language>.toml` of the workspace) a project's serve is handed at every
   * start, one request per language the project holds, when PanGloss lists `wordLists`. A refused one is logged and
   * skipped: the others and the load go on.
   */
  wordListsOf?(project: string): readonly WordListsRequest[];
  /** A project's serve did not take one of those lists (see `ServeEngineOptions.onWordListsRefused`). */
  onWordListsRefused?(project: string, request: WordListsRequest, error: EngineError): void;
  /** A project's serve took one of those lists at its start. */
  onWordListsTaken?(project: string, request: WordListsRequest): void;
  /**
   * The text policy (`.pangloss/text-policy.<language>.toml` of the workspace) a project's serve is handed at every
   * start, as `set` requests, when PanGloss lists `textPolicy`. Read fresh each time: nothing sent before is replayed. A
   * refused one (another language than the session's) is logged and skipped: the others and the load go on.
   */
  textPolicyOf?(project: string): readonly TextPolicyRequest[];
  /** PanGloss refused a dictionary pack at start; the host tells the person (see `ServeEngineOptions.onPackRefused`). */
  onPackRefused?(project: string, language: string | undefined, message: string): void;
  /** A project's serve started with import warnings (`ready.diagnostics`), once per change in the set of warnings; the host tells the person. */
  onImportWarnings?(project: string, diagnostics: readonly ReadyDiagnostic[]): void;
  /** Seam for tests: does this binary take `serve --dictionary`? Default: read `pangloss --describe`. */
  hasDictionaryFlag?(binary: string): Promise<boolean>;
  /** Seam for tests: does this binary's `--describe` say `inventory` answers `stemClasses`? Default: read it. */
  hasStemClasses?(binary: string): Promise<boolean>;
  /** Seam for tests: does this binary's `--describe` say `stems` takes `words[]` (`serveOps.stems.batch`)? Default: read it. */
  hasStemsBatch?(binary: string): Promise<boolean>;
  /** Quiet period before config events are acted on; default 300 ms. */
  configDebounceMs?: number;
}

/** Everything fixed when a pool is built: the binary, the settings, the limits per folder. */
interface Snapshot {
  binary: string;
  settings: SessionSettings;
  limits: Limits;
  router: EngineRouter;
}

interface Limits {
  /** Merged config limits per workspace folder; a project's own folder's entry is used. */
  byFolder: Map<string, ConfigLimits>;
  /** The user scope alone, for a session with no workspace folder. */
  user: ConfigLimits;
  /** A config file failed to read or parse (a half-written save): these limits are defaults, not what the user wrote. */
  invalid: boolean;
}

/** The set of warnings, order and repeats ignored: each is its code plus what it is about (`subjects`, else the description). */
function warningSet(diagnostics: readonly ReadyDiagnostic[]): string {
  const one = (d: ReadyDiagnostic) =>
    `${d.code}\n${d.subjects !== undefined && d.subjects.length > 0 ? JSON.stringify(d.subjects) : d.description}`;
  return [...new Set(diagnostics.map(one))].sort().join("\n\n");
}

const norm = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

/**
 * The engine side of the extension, with no `vscode` import (so it is tested on its own): the resolved
 * binary, one pool and router, and the settings snapshot they were built from. Hosts reach engines only through `engineOf` and `searchDepsFor`.
 *
 * - A pool is built lazily on first use and rebuilt after `reset` (a setting changed) or after
 *   `configFilesChanged` finds different limits (a `pangloss.config.json` changed).
 * - Serve limits (`pangloss.config` `limits`) are resolved per owning workspace folder: the folder that
 *   contains the project's source, else the first folder (the cached copy lives elsewhere, so a project
 *   outside every folder still takes the workspace's limits), else the user scope.
 */
export class EngineSession {
  readonly #deps: EngineSessionDeps;
  readonly #holder: PoolHolder<EnginePool, Snapshot>;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #epoch = 0;
  #dropping: Promise<void> = Promise.resolve();
  #waiters: Array<(reset: boolean) => void> = [];
  #running = false;
  #again = false;
  // `pangloss --describe` answers per binary, asked once and never by starting a pool.
  readonly #flags = new Map<string, Promise<boolean>>();
  readonly #described = new Map<string, Promise<unknown>>();
  readonly #stemClassFlags = new Map<string, Promise<boolean>>();
  readonly #stemsBatchFlags = new Map<string, Promise<boolean>>();
  /** The binaries already reported as too old: the person is told once. */
  readonly #toldOld = new Set<string>();
  /** The warning set last reported per source project (not per cached copy, whose path changes with every FieldWorks save), so a restart or a reload with the same warnings does not tell the person again. */
  readonly #warned = new Map<string, string>();

  constructor(deps: EngineSessionDeps) {
    this.#deps = deps;
    this.#holder = new PoolHolder<EnginePool, Snapshot>(() => this.#build());
  }

  async #build(): Promise<{ pool: EnginePool; router: Snapshot } | undefined> {
    const d = this.#deps;
    d.onLog("pool: build begins");
    const binary = await d.resolveBinary();
    if (binary === undefined) return undefined;
    const settings = d.settings();
    const limits = await this.#readLimits();
    const dictionaryFlag = d.dictionaries ? await this.#flagOf(binary) : false;
    const stemClasses = await this.#stemClassesOf(binary);
    const stemsBatch = await this.#stemsBatchOf(binary);
    const createEngine = d.createEngine ?? ((o) => new ServeEngine(o));
    const pool = new EnginePool({
      ...poolOptions(settings.maxResident, settings.idleMinutes),
      onLog: d.onLog,
      create: (project) => {
        const e = createEngine({
          command: binary,
          guess: settings.guess,
          limits: this.#limitsFor(snapshot.limits, project),
          ...(d.minVersion ? { minVersion: d.minVersion } : {}),
          onLog: d.onLog,
          ...(stemClasses ? { stemClasses } : {}),
          ...(stemsBatch ? { stemsBatch } : {}),
          ...(d.lexiconOf ? { lexicon: () => d.lexiconOf?.(project) } : {}),
          ...(d.onLexiconResent
            ? {
                onLexiconResent: (refusal, location) =>
                  d.onLexiconResent?.(project, refusal, location),
              }
            : {}),
          ...(d.wordListsOf ? { wordLists: () => d.wordListsOf?.(project) ?? [] } : {}),
          ...(d.onWordListsTaken
            ? {
                onWordListsTaken: (request: WordListsRequest) =>
                  d.onWordListsTaken?.(project, request),
              }
            : {}),
          ...(d.onWordListsRefused
            ? {
                onWordListsRefused: (request: WordListsRequest, error: EngineError) =>
                  d.onWordListsRefused?.(project, request, error),
              }
            : {}),
          ...(d.textPolicyOf ? { textPolicy: () => d.textPolicyOf?.(project) ?? [] } : {}),
          ...(d.dictionaries && dictionaryFlag
            ? {
                dictionaries: d.dictionaries,
                dictionaryFlag,
                onPackRefused: (language: string | undefined, message: string) =>
                  d.onPackRefused?.(project, language, message),
              }
            : {}),
        });
        let wasReady = false;
        e.onStateChange((st) => {
          d.onChange();
          if (
            st.kind === "error" &&
            st.error.code === "pangloss_too_old" &&
            !this.#toldOld.has(binary)
          ) {
            this.#toldOld.add(binary);
            d.onTooOld?.(st.error.message);
          }
          const ready = st.kind === "ready";
          if (ready && !wasReady && st.project === project) {
            d.onReady(project);
            this.#importWarnings(project, st.diagnostics ?? []);
          }
          wasReady = ready;
        });
        return e;
      },
    });
    const snapshot: Snapshot = {
      binary,
      settings,
      limits,
      router: createRouter(pool, { catalog: d.catalog, defaultProject: d.defaultProject }),
    };
    return { pool, router: snapshot };
  }

  #importWarnings(project: string, diagnostics: readonly ReadyDiagnostic[]): void {
    const key = norm(this.#deps.sourceOf(project) ?? project);
    const signature = warningSet(diagnostics);
    if (this.#warned.get(key) === signature) return;
    this.#warned.set(key, signature);
    if (diagnostics.length > 0) this.#deps.onImportWarnings?.(project, diagnostics);
  }

  async #readLimits(): Promise<Limits> {
    const user = this.#deps.userRoot;
    const byFolder = new Map<string, ConfigLimits>();
    let invalid = false;
    for (const f of this.#deps.folders()) {
      const { config, diagnostics } = await resolveConfig(this.#deps.fs, { user, workspace: f });
      byFolder.set(resolve(f), config.limits);
      invalid ||= diagnostics.some((d) => d.severity === "error");
    }
    const { config, diagnostics } = await resolveConfig(this.#deps.fs, { user });
    invalid ||= diagnostics.some((d) => d.severity === "error");
    return { byFolder, user: config.limits, invalid };
  }

  #limitsFor(limits: Limits, project: string): ConfigLimits {
    const folders = [...limits.byFolder.keys()];
    const source = this.#deps.sourceOf(project);
    let owner: string | undefined;
    if (source) {
      const abs = norm(resolve(source));
      for (const f of folders) {
        if (
          (abs === norm(f) || abs.startsWith(norm(f) + sep)) &&
          (!owner || f.length > owner.length)
        )
          owner = f;
      }
    }
    const chosen = owner ?? folders[0];
    return (chosen !== undefined ? limits.byFolder.get(chosen) : undefined) ?? limits.user;
  }

  /** `--describe` of a binary, run once. */
  #describe(binary: string): Promise<unknown> {
    let p = this.#described.get(binary);
    if (!p) {
      p = describe(binary);
      this.#described.set(binary, p);
    }
    return p;
  }

  #flagOf(binary: string): Promise<boolean> {
    let p = this.#flags.get(binary);
    if (!p) {
      p = this.#deps.hasDictionaryFlag
        ? this.#deps.hasDictionaryFlag(binary)
        : this.#describe(binary).then(describeHasDictionaryFlag);
      this.#flags.set(binary, p);
    }
    return p;
  }

  #stemsBatchOf(binary: string): Promise<boolean> {
    let p = this.#stemsBatchFlags.get(binary);
    if (!p) {
      p = this.#deps.hasStemsBatch
        ? this.#deps.hasStemsBatch(binary)
        : this.#describe(binary).then(describeHasStemsBatch);
      this.#stemsBatchFlags.set(binary, p);
    }
    return p;
  }

  #stemClassesOf(binary: string): Promise<boolean> {
    let p = this.#stemClassFlags.get(binary);
    if (!p) {
      p = this.#deps.hasStemClasses
        ? this.#deps.hasStemClasses(binary)
        : this.#describe(binary).then(describeHasStemClasses);
      this.#stemClassFlags.set(binary, p);
    }
    return p;
  }

  /**
   * The binary takes `serve --dictionary` (its `--describe` lists it). Asked of the binary itself, cached per binary,
   * and never starts a pool or a serve: a document of dictionary languages alone gets a true answer. False when there
   * is no binary or the host passes no packs.
   */
  async dictionaryFlag(): Promise<boolean> {
    if (!this.#deps.dictionaries) return false;
    const binary = await this.#deps.resolveBinary();
    return binary === undefined ? false : this.#flagOf(binary);
  }

  /** The built pool, if any; undefined before first use and after a reset. */
  pool(): EnginePool | undefined {
    return this.#holder.current();
  }

  stateOf(project: string): EngineState {
    return this.pool()?.stateOf(project) ?? { kind: "idle" };
  }

  loaded(): LoadedGrammar[] {
    return this.pool()?.loaded() ?? [];
  }

  /** Stops one project's serve; the next request starts it again. */
  async release(project: string | undefined): Promise<void> {
    this.#deps.onLog(`pool: release ${project ?? "(none)"}`);
    if (project) {
      await this.pool()?.release(project);
    }
    this.#deps.onChange();
  }

  /** The cached handle of a project whose serve is ready now; undefined otherwise (nothing is started). */
  readyEngine(project: string | undefined): PanGlossEngine | undefined {
    const p = this.pool();
    return project && p?.stateOf(project).kind === "ready" ? p.engine(project) : undefined;
  }

  /** Writing-system metadata from a project's ready `serve` (`ready.writingSystems`, v0.52.0 `#1745`), without reading `.fwdata`. */
  writingSystemsOf(project: string | undefined): WsInfo[] | undefined {
    const st = project ? this.stateOf(project) : undefined;
    return st?.kind === "ready" ? wsInfoFromReady(st) : undefined;
  }

  /** Like `readyEngine`, but also a serve that is still starting (nothing is started): a call waits for its load. */
  startedEngine(project: string | undefined): PanGlossEngine | undefined {
    const p = this.pool();
    const kind = project ? p?.stateOf(project).kind : undefined;
    return project && (kind === "ready" || kind === "loading") ? p?.engine(project) : undefined;
  }

  /** The catalog's projects that have a `startedEngine`, to send a changed file to. */
  startedEngines<T extends { project: string }>(
    catalog: readonly T[],
  ): (T & { engine: PanGlossEngine })[] {
    return catalog.flatMap((c) => {
      const engine = this.startedEngine(c.project);
      return engine ? [{ ...c, engine }] : [];
    });
  }

  /** The engine of one project, loaded on its cached copy (L17), never on the source; or why there is none. */
  async engineOf(project: string | undefined): Promise<Result<PanGlossEngine>> {
    const r = await this.#engineAndSnapshot(project);
    return r.ok ? { ok: true, value: r.value.engine } : r;
  }

  async #engineAndSnapshot(
    project: string | undefined,
  ): Promise<Result<{ engine: PanGlossEngine; snap: Snapshot }>> {
    if (!project) return noProject("pick a FieldWorks project first");
    const snap = await this.#holder.get();
    // The one place a late caller learns the project was closed while it waited: no process was started for it.
    if (!snap && this.#holder.stopped) return noProject("no project is chosen");
    if (!snap) {
      return {
        ok: false,
        error: { code: "no_binary", message: "the pangloss binary could not be prepared" },
      };
    }
    const engine = snap.router({ project });
    const r = await engine.loadProject(project);
    this.#deps.onChange();
    return r.ok ? { ok: true, value: { engine, snap } } : r;
  }

  /** The engine of `project` (it screens and confirms on the one serve) and its lexicon. */
  async searchDepsFor(
    project: string | undefined,
    lexicon: Lexicon | undefined,
  ): Promise<Result<WorkspaceDeps>> {
    const got = await this.#engineAndSnapshot(project);
    if (!got.ok) return got;
    if (!project || !lexicon) return noProject(`project ${project} is not open`);
    const addedStems = addedStemIds(this.#deps.lexiconOf?.(project));
    return { ok: true, value: { engine: got.value.engine, lexicon, addedStems } };
  }

  /** A setting changed: drop the pool and snapshot; the next request builds afresh. */
  async reset(): Promise<void> {
    this.#deps.onLog(`pool: reset`);
    this.#epoch++;
    const dropping = this.#holder.reset();
    this.#dropping = dropping.then(
      () => undefined,
      () => undefined,
    );
    await dropping;
    this.#deps.onChange();
  }

  /** The project was closed (#494): every PanGloss stops, one still starting is stopped when it arrives, and no request starts another until `resume`. */
  async stop(): Promise<void> {
    this.#deps.onLog(`pool: stop`);
    this.#epoch++;
    const dropping = this.#holder.stop();
    // `whenSettled` waits for the pool being stopped, as for a reset.
    this.#dropping = dropping.then(
      () => undefined,
      () => undefined,
    );
    await dropping;
    this.#deps.onChange();
  }

  /** A project is chosen again. */
  resume(): void {
    this.#holder.resume();
  }

  /** Counts the restarts of PanGloss: a read that began under another number was cut short by one. */
  get epoch(): number {
    return this.#epoch;
  }

  /**
   * Resolves when PanGloss is not being restarted: a changed `pangloss.config.json` still being weighed, and a pool
   * still being stopped, are waited for. A reader that starts then reads on the engines that stay.
   */
  async whenSettled(): Promise<void> {
    if (this.#waiters.length > 0 || this.#running)
      await new Promise<void>((done) => this.#waiters.push(() => done()));
    await this.#dropping;
  }

  /**
   * A `vern.pangloss` or `vern.engine` setting event arrived. VS Code also fires one when a key is written with the value
   * it already has (a settings.json gaining `maxResident: 2` beside the default 2), and the event can land after serves have
   * started; resetting then would stop them for nothing. Resets only when the binary or a setting the pool was built from
   * differs. An event that lands while the pool is being built waits for the build and then compares against its snapshot,
   * so the serves the build is about to feed are not stopped for nothing. Rejects when the build (binary resolution) fails.
   */
  async settingsChanged(): Promise<void> {
    if (this.#holder.building()) await this.#holder.get();
    const snap = this.#holder.currentRouter();
    // Nothing built and nothing building: the next build reads the new values.
    if (!snap) return;
    const now = this.#deps.settings();
    const was = snap.settings;
    const same =
      now.guess === was.guess &&
      now.maxResident === was.maxResident &&
      now.idleMinutes === was.idleMinutes;
    if (same && (await this.#deps.resolveBinary()) === snap.binary) {
      // Not a change, unless a reset or rebuild ran while the binary was asked.
      if (this.#holder.currentRouter() === snap) return;
    }
    await this.reset();
  }

  /**
   * A `pangloss.config.json` or the workspace folders changed: after the events settle (a save is often
   * several), re-read the limits and rebuild only if they differ, so a language edit does not restart
   * serves. One check runs at a time; an event during it earns one more run. A config that does not
   * parse (a half-written save) keeps the previous limits. Resolves true when it reset.
   */
  configFilesChanged(): Promise<boolean> {
    return new Promise((done) => {
      this.#waiters.push(done);
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => void this.#flush(), this.#deps.configDebounceMs ?? 300);
    });
  }

  async #flush(): Promise<void> {
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = true;
    let reset = false;
    try {
      do {
        this.#again = false;
        reset = (await this.#recheckLimits()) || reset;
      } while (this.#again);
    } finally {
      this.#running = false;
      const waiters = this.#waiters.splice(0);
      for (const w of waiters) w(reset);
    }
  }

  async #recheckLimits(): Promise<boolean> {
    const snap = this.#holder.currentRouter();
    if (!snap) return false;
    const fresh = await this.#readLimits();
    // A reset or a rebuild while we read: this answer is for a pool that is gone.
    if (this.#holder.currentRouter() !== snap) return false;
    if (fresh.invalid || sameLimits(fresh, snap.limits)) return false;
    await this.reset();
    return true;
  }

  async dispose(): Promise<void> {
    clearTimeout(this.#timer);
    for (const w of this.#waiters.splice(0)) w(false);
    await this.#holder.dispose();
  }
}

const noProject = (message: string): Result<never> => ({
  ok: false,
  error: { code: "no_project", message },
});

const sameLimits = (a: Limits, b: Limits): boolean =>
  JSON.stringify([[...a.byFolder].sort(), a.user]) ===
  JSON.stringify([[...b.byFolder].sort(), b.user]);
