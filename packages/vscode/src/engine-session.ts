import { resolve, sep } from "node:path";
import type { Lexicon } from "@vern/engine";
import {
  type CatalogProject,
  CliQueryScreen,
  type CliQueryScreenOptions,
  type ConfigFileSystem,
  type ConfigLimits,
  createRouter,
  EnginePool,
  type EngineRouter,
  type EngineState,
  type LoadedGrammar,
  type PanGlossEngine,
  type QueryScreen,
  type Result,
  resolveConfig,
  ServeEngine,
  type ServeEngineOptions,
  type WorkspaceDeps,
} from "@vern/engine";
import { PoolHolder } from "./pool-holder.ts";
import { poolOptions } from "./pool-settings.ts";

/** The settings a pool is built from; read once per pool, so the serves and the query screens agree. */
export interface SessionSettings {
  guess: boolean;
  maxResident: number | undefined;
  idleMinutes: number | undefined;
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
  /** Seams for tests; default to the real serve and `pangloss screen`. */
  createEngine?(opts: ServeEngineOptions): PanGlossEngine;
  /** Quiet period before config events are acted on; default 300 ms. */
  configDebounceMs?: number;
  createScreen?(spec: CliQueryScreenOptions): QueryScreen;
}

/** Everything fixed when a pool is built: the binary, the settings, the limits per folder, the screens. */
interface Snapshot {
  binary: string;
  settings: SessionSettings;
  limits: Limits;
  screens: Map<string, QueryScreen>;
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

const norm = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

/**
 * The engine side of the extension, with no `vscode` import (so it is tested on its own): the resolved
 * binary, one pool and router, the settings snapshot they were built from, and one query screen per
 * project. Hosts reach engines only through `engineOf` and `searchDepsFor`.
 *
 * - A pool is built lazily on first use and rebuilt after `reset` (a setting changed) or after
 *   `configFilesChanged` finds different limits (a `pangloss.config.json` changed).
 * - Serve limits (`pangloss.config` `limits`) are resolved per owning workspace folder: the folder that
 *   contains the project's source, else the first folder (the cached copy lives elsewhere, so a project
 *   outside every folder still takes the workspace's limits), else the user scope.
 * - The query screen of a project is built once per pool (until the project is released), with the pool's `guess`.
 */
export class EngineSession {
  readonly #deps: EngineSessionDeps;
  readonly #holder: PoolHolder<EnginePool, Snapshot>;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #waiters: Array<(reset: boolean) => void> = [];
  #running = false;
  #again = false;

  constructor(deps: EngineSessionDeps) {
    this.#deps = deps;
    this.#holder = new PoolHolder<EnginePool, Snapshot>(() => this.#build());
  }

  async #build(): Promise<{ pool: EnginePool; router: Snapshot } | undefined> {
    const d = this.#deps;
    const binary = await d.resolveBinary();
    if (binary === undefined) return undefined;
    const settings = d.settings();
    const limits = await this.#readLimits();
    const createEngine = d.createEngine ?? ((o) => new ServeEngine(o));
    const pool = new EnginePool({
      ...poolOptions(settings.maxResident, settings.idleMinutes),
      onLog: d.onLog,
      create: (project) => {
        const e = createEngine({
          command: binary,
          guess: settings.guess,
          limits: this.#limitsFor(snapshot.limits, project),
          onLog: d.onLog,
        });
        let wasReady = false;
        e.onStateChange((st) => {
          d.onChange();
          const ready = st.kind === "ready";
          if (ready && !wasReady && st.project === project) d.onReady(project);
          wasReady = ready;
        });
        return e;
      },
    });
    const snapshot: Snapshot = {
      binary,
      settings,
      limits,
      screens: new Map(),
      router: createRouter(pool, { catalog: d.catalog, defaultProject: d.defaultProject }),
    };
    return { pool, router: snapshot };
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
    if (project) {
      await this.pool()?.release(project);
      this.#holder.currentRouter()?.screens.delete(project);
    }
    this.#deps.onChange();
  }

  /** The cached handle of a project whose serve is ready now; undefined otherwise (nothing is started). */
  readyEngine(project: string | undefined): PanGlossEngine | undefined {
    const p = this.pool();
    return project && p?.stateOf(project).kind === "ready" ? p.engine(project) : undefined;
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

  /** The engine of `project`, the one query screen reading that same copy, and its lexicon. */
  async searchDepsFor(
    project: string | undefined,
    lexicon: Lexicon | undefined,
  ): Promise<Result<WorkspaceDeps>> {
    const got = await this.#engineAndSnapshot(project);
    if (!got.ok) return got;
    const { engine, snap } = got.value;
    if (!project || !lexicon) return noProject(`project ${project} is not open`);
    let screen = snap.screens.get(project);
    if (!screen) {
      // `pangloss screen` takes no limit flags (0.39.x), so only the serve runs under the config's limits.
      const spec: CliQueryScreenOptions = {
        command: snap.binary,
        grammar: project,
        guess: snap.settings.guess,
      };
      screen = (this.#deps.createScreen ?? ((s) => new CliQueryScreen(s)))(spec);
      snap.screens.set(project, screen);
    }
    return { ok: true, value: { screen, engine, lexicon } };
  }

  /** A setting changed: drop the pool and snapshot; the next request builds afresh. */
  async reset(): Promise<void> {
    await this.#holder.reset();
    this.#deps.onChange();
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
