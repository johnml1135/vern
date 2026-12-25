import { basename } from "node:path";
import type { CatalogProject } from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import { ProjectLifecycle } from "./close-project.ts";
import {
  catalogOf,
  type GrammarProject,
  GrammarProjects,
  grammarNamed,
  openSetChanges,
  vernacularOf,
} from "./grammar-catalog.ts";
import type { GrammarChange, ReloadAttempt } from "./grammar-change.ts";
import { type OpenProjectPaths, ProjectNames } from "./project-names.ts";
import { ProjectScoped, type Stoppable } from "./startup.ts";

/** The primary project's handle metadata needed by `ProjectRegistry`. */
export interface PrimaryProjectHandle {
  readonly sourcePath: string;
  readonly cachedPath: string;
}

/** The primary project slot (`ProjectSession` in production, a fake in unit tests). */
export interface PrimaryProjectSlot {
  readonly project: PrimaryProjectHandle | undefined;
  readonly index: ProjectIndex | undefined;
  readonly change: GrammarChange;
  open(source: string): Promise<boolean>;
  close(): void;
  tryReload(): Promise<ReloadAttempt>;
}

/** Engine lifecycle hooks owned by `EngineSession`. */
export interface RegistryEngineHooks {
  release(project: string): Promise<void>;
  stop(): Promise<void>;
  resume(): void;
}

/** Per-project workspace input eviction hooks owned by `WorkspaceInputs`. */
export interface RegistryWorkspaceInputs {
  clearProject(project: string): void;
  clearAll(): void;
}

/** Persistent workspace state hooks supplied by the host. */
export interface RegistryStateHooks {
  isChosen(): boolean;
  isClosed(): boolean;
  /** Configured extra projects (`vern.grammarProjects`), empty while closed (#494). */
  listed(): readonly string[];
  /** Raw `vern.grammarProjects` setting even while closed, for disambiguation during reopen (#702). */
  configuredRaw(): readonly string[];
  rememberOpen(source: string): Promise<void>;
  rememberClosed(): Promise<void>;
}

/** Callbacks for opening/re-indexing extra grammar projects (`vern.grammarProjects`). */
export interface RegistryExtrasHooks {
  open(source: string): Promise<{ handle: GrammarProject["handle"]; index: ProjectIndex }>;
  reindex(cachedPath: string): Promise<ProjectIndex>;
  onError?(source: string, error: unknown): void;
}

export interface ProjectRegistryDeps {
  primary: PrimaryProjectSlot;
  extras: RegistryExtrasHooks;
  engine: RegistryEngineHooks;
  workspaceInputs: RegistryWorkspaceInputs;
  state: RegistryStateHooks;
  /** Awaited before closing so an in-flight startup restore cannot overwrite closed state. */
  beforeClose?: () => Promise<void>;
  /** Starts things that exist only while a project is chosen (#482). */
  startScoped?: (add: (d: Stoppable) => void) => void;
  /** Runs after `scoped.update(...)` so the host can sync context keys and first-use notices. */
  onScopedChanged?: (info: { chosen: boolean; started: boolean }) => void;
  /** Runs inside `openPrimary` after reopening from a closed workspace so configured extras come back atomically (#494, #702). */
  onReopened?: () => void;
  /** Runs after the extra projects list changes so the host can sync folder watchers and change trackers. */
  onExtrasChanged?: (extras: readonly GrammarProject[]) => void;
  /** Live writing systems from `ready.writingSystems` (`#1745`), preferred over `ProjectIndex.ws()` when ready. */
  wsOf?: (project: string) => readonly { id: string; kind: "vern" | "analysis" }[] | undefined;
}

/** One open project in the ordered project set (`GLOSSARY.md`). Entry 0 is the default when a primary is open. */
export interface ProjectSetEntry {
  /** The project's own `.fwdata` path, never the cached copy Vern reads. */
  readonly source: string;
  /** The cached copy Vern reads (also the engine pool key). */
  readonly copy: string;
  readonly index: ProjectIndex;
  readonly vernacular: readonly string[];
  /** True for the primary/default project for untagged text. */
  readonly isDefault: boolean;
}

/** Snapshot of the ordered project set. */
export interface ProjectSetSnapshot {
  readonly entries: readonly ProjectSetEntry[];
  readonly defaultCopy: string | undefined;
  readonly defaultSource: string | undefined;
  readonly catalog: readonly CatalogProject[];
  readonly sources: readonly string[];
}

export type ProjectEventKind = "opened" | "reloaded" | "removed" | "closed" | "set-changed";

export interface ProjectEvent {
  readonly kind: ProjectEventKind;
  readonly oldCopy?: string;
  readonly oldSource?: string;
  readonly newCopy?: string;
  readonly source?: string;
  readonly set: ProjectSetSnapshot;
}

export type ProjectEventListener = (event: ProjectEvent) => void;

export interface InvalidationContext {
  readonly reason: "reload" | "close";
  readonly oldCopy?: string;
}

export type InvalidationHandler = (context: InvalidationContext) => void | Promise<void>;

/**
 * Owns the ordered **project set** (`GLOSSARY.md`), `ProjectNames` (including pending configured entries for #702),
 * `ProjectScoped` (#482), `ProjectLifecycle` (#494), `GrammarProjects` (#336), and per-project memo eviction
 * (#327, #697) in one vscode-free place. Emits typed lifecycle events so features react without private shadow maps.
 */
export class ProjectRegistry implements Stoppable {
  readonly #deps: ProjectRegistryDeps;
  readonly #grammarProjects: GrammarProjects;
  readonly #lifecycle: ProjectLifecycle;
  readonly #openSetChanged = openSetChanges();
  readonly #listeners = new Set<ProjectEventListener>();
  readonly #invalidators = new Set<InvalidationHandler>();
  readonly names: ProjectNames;
  readonly scoped: ProjectScoped;

  #extras: GrammarProject[] = [];
  /** Tracks whether the first sync finished and how many syncs / closed-state picks are running (#702). */
  #extrasSynced = false;
  #syncDepth = 0;
  #pickingDepth = 0;
  /** True while `close()` releases extras so it emits one `closed` event instead of per-extra `removed` events. */
  #closing = false;
  /** Captured in `close()` before `primary.close()` clears the active handle. */
  #closingCopy: string | undefined;
  #closingSource: string | undefined;
  /** Reflects live chosen state during an in-flight `openPrimary`/`close` emit before persistence settles. */
  #chosenOverride: boolean | undefined;
  /** Collects extras dropped during an active `#syncExtras()` run, flushed after `#extras` updates. */
  #pendingRemoved: { oldCopy: string; source?: string; release: Promise<void> }[] = [];

  constructor(deps: ProjectRegistryDeps) {
    this.#deps = deps;
    this.names = new ProjectNames(
      () => this.#openPaths(),
      () => {
        if (this.#pickingDepth > 0) return this.#deps.state.configuredRaw();
        return !this.#extrasSynced || this.#syncDepth > 0 ? this.#deps.state.listed() : [];
      },
    );
    this.scoped = new ProjectScoped((add) => this.#deps.startScoped?.(add));
    this.#grammarProjects = new GrammarProjects({
      open: (source) => deps.extras.open(source),
      reindex: (cached) => deps.extras.reindex(cached),
      onReplaced: async (previousCachedPath, project) => {
        await this.invalidate(previousCachedPath, {
          newCopy: project.handle.cachedPath,
          source: project.source,
        });
      },
      onRemoved: (cachedPath) => {
        const source = this.#extras.find((p) => p.handle.cachedPath === cachedPath)?.source;
        deps.workspaceInputs.clearProject(cachedPath);
        const release = deps.engine.release(cachedPath);
        if (!this.#closing) {
          this.#pendingRemoved.push({
            oldCopy: cachedPath,
            ...(source !== undefined ? { source } : {}),
            release,
          });
        } else {
          void release;
        }
      },
      ...(deps.extras.onError ? { onError: deps.extras.onError } : {}),
    });
    this.#lifecycle = new ProjectLifecycle(
      {
        remember: async () => {
          await deps.beforeClose?.();
          this.#closingCopy = deps.primary.project?.cachedPath;
          this.#closingSource = deps.primary.project?.sourcePath;
          await deps.state.rememberClosed();
        },
        stopScoped: () => this.syncScoped(),
        releaseOpen: () => {
          const oldCopy = this.#closingCopy;
          const oldSource = this.#closingSource;
          deps.primary.close();
          this.#extras = [];
          this.#chosenOverride = false;
          // Emit immediately when live state clears so listeners never observe half-closed state mid-await.
          this.#emit({
            kind: "closed",
            ...(oldCopy !== undefined ? { oldCopy } : {}),
            ...(oldSource !== undefined ? { source: oldSource } : {}),
            set: this.snapshot(),
          });
        },
        releaseExtras: async () => {
          this.#closing = true;
          try {
            this.#extras = await this.#grammarProjects.sync([]);
            this.#extrasSynced = true;
            this.#openSetChanged(this.#extras);
            deps.onExtrasChanged?.(this.#extras);
          } finally {
            this.#closing = false;
          }
        },
        stopEngines: () => deps.engine.stop(),
        resumeEngines: () => deps.engine.resume(),
        forgetAnswers: async () => {
          const oldCopy = this.#closingCopy;
          this.#closingCopy = undefined;
          this.#closingSource = undefined;
          deps.workspaceInputs.clearAll();
          if (oldCopy !== undefined) deps.workspaceInputs.clearProject(oldCopy);
          for (const fn of this.#invalidators) {
            await fn({ reason: "close", ...(oldCopy !== undefined ? { oldCopy } : {}) });
          }
          this.#chosenOverride = undefined;
        },
      },
      () => deps.state.isChosen(),
    );
  }

  /** Registers a listener for typed project lifecycle events. */
  onEvent(listener: ProjectEventListener): Stoppable {
    this.#listeners.add(listener);
    return { dispose: () => void this.#listeners.delete(listener) };
  }

  /**
   * Registers a per-project memo eviction callback run on every reload (after `engine.release` and
   * `workspaceInputs.clearProject`) and on close (after `engine.stop` and `workspaceInputs.clearAll`).
   */
  onInvalidate(handler: InvalidationHandler): Stoppable {
    this.#invalidators.add(handler);
    return { dispose: () => void this.#invalidators.delete(handler) };
  }

  get scopedRunning(): boolean {
    return this.scoped.running;
  }

  /** Starts or stops `ProjectScoped` based on whether a project is chosen. */
  syncScoped(): void {
    const wasRunning = this.scoped.running;
    const chosen = this.#deps.state.isChosen();
    this.scoped.update(chosen);
    this.#deps.onScopedChanged?.({ chosen, started: this.scoped.running && !wasRunning });
  }

  /**
   * Live chosen state: reflects an in-flight `openPrimary`/`close` transition immediately while events emit,
   * falling back to persisted workspace state otherwise (#482, #494).
   */
  isChosen(): boolean {
    return this.#chosenOverride ?? this.#deps.state.isChosen();
  }

  /** The primary project's cached copy, or undefined when none is open. */
  defaultCopy(): string | undefined {
    return this.#deps.primary.project?.cachedPath;
  }

  /** The primary project's own `.fwdata` path, or undefined when none is open. */
  defaultSource(): string | undefined {
    return this.#deps.primary.project?.sourcePath;
  }

  /** The primary project's index, or undefined when none is open. */
  defaultIndex(): ProjectIndex | undefined {
    return this.#deps.primary.index;
  }

  /** True when a primary project handle and index are both open. */
  hasProject(): boolean {
    return this.#deps.primary.project !== undefined && this.#deps.primary.index !== undefined;
  }

  /** The additional open grammar projects (`vern.grammarProjects`). */
  extras(): readonly GrammarProject[] {
    return this.#extras;
  }

  /** The router catalog: default project first, then additional projects (deduped by copy). */
  catalog(): CatalogProject[] {
    const primary = this.#deps.primary;
    const open =
      primary.project && primary.index
        ? { cachedPath: primary.project.cachedPath, index: primary.index }
        : undefined;
    return catalogOf(open, this.#extras, this.#deps.wsOf);
  }

  /** Ordered snapshot of the entire project set. */
  snapshot(): ProjectSetSnapshot {
    const entries: ProjectSetEntry[] = [];
    const seen = new Set<string>();
    const primary = this.#deps.primary;
    if (primary.project && primary.index) {
      seen.add(primary.project.cachedPath);
      entries.push({
        source: primary.project.sourcePath,
        copy: primary.project.cachedPath,
        index: primary.index,
        vernacular: vernacularOf(primary.index, this.#deps.wsOf?.(primary.project.cachedPath)),
        isDefault: true,
      });
    }
    for (const p of this.#extras) {
      if (seen.has(p.handle.cachedPath)) continue;
      seen.add(p.handle.cachedPath);
      entries.push({
        source: p.source,
        copy: p.handle.cachedPath,
        index: p.index,
        vernacular: vernacularOf(p.index, this.#deps.wsOf?.(p.handle.cachedPath)),
        isDefault: false,
      });
    }
    return {
      entries,
      defaultCopy: primary.project?.cachedPath,
      defaultSource: primary.project?.sourcePath,
      catalog: entries.map((e) => ({ project: e.copy, vernacular: [...e.vernacular] })),
      sources: entries.map((e) => e.source),
    };
  }

  /** The source `.fwdata` path for a copy (or undefined if not open). */
  sourceOf(copy: string): string | undefined {
    const primary = this.#deps.primary.project;
    if (primary?.cachedPath === copy) return primary.sourcePath;
    return this.#extras.find((p) => p.handle.cachedPath === copy)?.source;
  }

  /** The name, own file and index of the project at `project` (default project when omitted). */
  grammarOf(project?: string): { name: string; source: string; index: ProjectIndex } | undefined {
    const primary = this.#deps.primary;
    return grammarNamed(project, primary.project, primary.index, this.#extras);
  }

  /** Convenience label for a project's source path or copy (`ProjectNames.label`). */
  labelOf(project: string): string {
    return this.names.label(project);
  }

  /** Fallback name from a project's own file stem when not open. */
  nameOf(project: string): string {
    return this.grammarOf(project)?.name ?? basename(project, ".fwdata");
  }

  /** Restores a previously saved primary project at startup without rewriting workspace state. */
  async restorePrimary(source: string): Promise<boolean> {
    const oldCopy = this.#deps.primary.project?.cachedPath;
    const oldSource = this.#deps.primary.project?.sourcePath;
    const oldIndex = this.#deps.primary.index;
    const ok = await this.#deps.primary.open(source);
    if (!ok) return false;
    const next = this.#deps.primary.project;
    const nextIndex = this.#deps.primary.index;
    if (next && (next.cachedPath !== oldCopy || nextIndex !== oldIndex)) {
      this.#emit({
        kind: "opened",
        ...(oldCopy !== undefined ? { oldCopy } : {}),
        ...(oldSource !== undefined ? { oldSource } : {}),
        newCopy: next.cachedPath,
        source: next.sourcePath,
        set: this.snapshot(),
      });
    }
    return true;
  }

  /** Picks/switches the primary project, serialized with `close()` (#494) and guarding pending names (#702). */
  openPrimary(source: string): Promise<boolean> {
    return this.#lifecycle.choose(async () => {
      const wasClosed = this.#deps.state.isClosed();
      const oldCopy = this.#deps.primary.project?.cachedPath;
      const oldSource = this.#deps.primary.project?.sourcePath;
      const oldIndex = this.#deps.primary.index;
      if (wasClosed) this.#pickingDepth++;
      try {
        if (!(await this.#deps.primary.open(source))) return false;
        this.#chosenOverride = true;
        const next = this.#deps.primary.project;
        const nextIndex = this.#deps.primary.index;
        // Emit immediately after primary state mutates, before awaiting workspaceState persistence.
        if (next && (next.cachedPath !== oldCopy || nextIndex !== oldIndex)) {
          this.#emit({
            kind: "opened",
            ...(oldCopy !== undefined ? { oldCopy } : {}),
            ...(oldSource !== undefined ? { oldSource } : {}),
            newCopy: next.cachedPath,
            source: next.sourcePath,
            set: this.snapshot(),
          });
        }
        await this.#deps.state.rememberOpen(source);
        if (wasClosed) this.#extrasSynced = false;
      } finally {
        this.#chosenOverride = undefined;
        if (wasClosed) this.#pickingDepth--;
      }
      this.syncScoped();
      if (wasClosed) this.#deps.onReopened?.();
      return true;
    });
  }

  /** Reloads the primary project via its session; `onReloaded` runs `invalidate(previousCachedPath)`. */
  reloadPrimary(): Promise<ReloadAttempt> {
    return this.#deps.primary.tryReload();
  }

  /** Reloads one additional project; `onReplaced` runs `invalidate(previousCachedPath, project)`. */
  reloadExtra(source: string): Promise<void> {
    return this.#grammarProjects.reloadProject(source);
  }

  /**
   * Synchronizes the additional projects (`vern.grammarProjects`). Releases and evicts removed copies, updates
   * `ProjectNames` pending state cleanly even when an open fails (#702), and emits `removed` / `set-changed`.
   */
  async syncExtras(): Promise<readonly GrammarProject[]> {
    const configured = this.#deps.state.listed();
    const beforeSources = this.#extras.map((p) => p.source);
    const hadPendingStartup = !this.#extrasSynced && configured.length > 0;
    this.#syncDepth++;
    let removed: { oldCopy: string; source?: string; release: Promise<void> }[] = [];
    try {
      if (configured.length > 0 || this.#extras.length > 0) {
        this.#extras = await this.#grammarProjects.sync(configured);
      }
      removed = this.#pendingRemoved;
      this.#pendingRemoved = [];
    } finally {
      this.#syncDepth--;
      this.#extrasSynced = true;
    }
    this.#deps.onExtrasChanged?.(this.#extras);
    const setChanged = this.#openSetChanged(this.#extras);
    const snapshot = this.snapshot();
    for (const r of removed) {
      this.#emit({
        kind: "removed",
        oldCopy: r.oldCopy,
        ...(r.source !== undefined ? { source: r.source } : {}),
        set: snapshot,
      });
    }
    const afterSources = this.#extras.map((p) => p.source);
    const keptBefore = beforeSources.filter((s) => afterSources.includes(s));
    const keptAfter = afterSources.filter((s) => beforeSources.includes(s));
    const addedOrReordered =
      afterSources.some((s) => !beforeSources.includes(s)) ||
      keptAfter.some((s, i) => s !== keptBefore[i]);
    if (addedOrReordered || (removed.length === 0 && (setChanged || hadPendingStartup))) {
      this.#emit({ kind: "set-changed", set: snapshot });
    }
    await Promise.all(removed.map((r) => r.release));
    return this.#extras;
  }

  /**
   * Evicts every per-project answer for `previousCachedPath` on reload (#327, #336, #697): releases the old serve,
   * clears per-project `WorkspaceInputs` (plus attached roots/refusals/notices), runs all registered invalidators,
   * and emits a `reloaded` lifecycle event.
   */
  async invalidate(
    previousCachedPath: string,
    opts?: { newCopy?: string; source?: string },
  ): Promise<void> {
    await this.#deps.engine.release(previousCachedPath);
    this.#deps.workspaceInputs.clearProject(previousCachedPath);
    for (const fn of this.#invalidators) {
      await fn({ reason: "reload", oldCopy: previousCachedPath });
    }
    this.#emit({
      kind: "reloaded",
      oldCopy: previousCachedPath,
      ...(opts?.newCopy !== undefined ? { newCopy: opts.newCopy } : {}),
      ...(opts?.source !== undefined ? { source: opts.source } : {}),
      set: this.snapshot(),
    });
  }

  /** Closes the chosen project(s) (#494), serialized with `openPrimary()`. */
  close(): Promise<boolean> {
    return this.#lifecycle.close();
  }

  dispose(): void {
    this.scoped.dispose();
    this.#listeners.clear();
    this.#invalidators.clear();
  }

  #openPaths(): OpenProjectPaths[] {
    const primary = this.#deps.primary.project;
    return [
      ...(primary ? [{ source: primary.sourcePath, copy: primary.cachedPath }] : []),
      ...this.#extras.map((p) => ({ source: p.source, copy: p.handle.cachedPath })),
    ];
  }

  #emit(event: ProjectEvent): void {
    for (const listener of [...this.#listeners]) listener(event);
  }
}
