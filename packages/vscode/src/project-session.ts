import { access, mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { type IndexOptions, openProject, type ProjectHandle, ProjectIndex } from "@vern/fieldworks";
import * as vscode from "vscode";
import { type GrammarChange, GrammarChangeTracker, type ReloadAttempt } from "./grammar-change.ts";

export const POLL_MS = 5000;
/** FieldWorks must leave the files alone this long before a reload reads them. */
export const SETTLE_MS = 1000;
/** A burst of file events (a save writes several files) is looked at once. */
const EVENT_DEBOUNCE_MS = 500;
/** Folders of Vern's own storage whose projects cannot change: the downloaded sample and unpacked backups (#307). */
const FIXED_FOLDERS = ["samples", "backups"];

/**
 * Watches a project's folder (outside the workspace, so a RelativePattern) for its project file and its
 * writing-system files and calls `onChange` once per burst of events. Not for the downloaded sample or an unpacked
 * backup: their copies cannot change. Shared by the open project and every extra grammar project (#336).
 */
export function watchProjectFolder(
  source: string,
  cacheDir: string,
  onChange: () => void,
): vscode.Disposable {
  if (FIXED_FOLDERS.some((f) => source.startsWith(join(cacheDir, f)))) return { dispose() {} };
  const folder = vscode.Uri.file(dirname(source));
  let debounce: NodeJS.Timeout | undefined;
  const again = () => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(onChange, EVENT_DEBOUNCE_MS);
    debounce.unref();
  };
  const watchers: vscode.Disposable[] = [];
  for (const glob of [basename(source), "WritingSystemStore/*"]) {
    const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, glob));
    watchers.push(w, w.onDidChange(again), w.onDidCreate(again), w.onDidDelete(again));
  }
  return {
    dispose() {
      if (debounce) clearTimeout(debounce);
      for (const w of watchers) w.dispose();
    },
  };
}

/**
 * Holds the open project's cached copy and index. FieldWorks re-saves the source; we notice by file watcher and a
 * light poll while the window has focus, say so on the status bar (#327), and reload only when the person asks (L5),
 * never under their cursor.
 */
export class ProjectSession implements vscode.Disposable {
  project: ProjectHandle | undefined;
  index: ProjectIndex | undefined;
  reloadPending = false;
  /** The copy `index` was built from, and whether the last reload failed. */
  private indexedFrom: string | undefined;
  private reloadFailed = false;
  private timer: NodeJS.Timeout | undefined;
  private watcher: vscode.Disposable | undefined;
  private readonly tracker: GrammarChangeTracker;
  private readonly cacheDir: string;
  private readonly indexOpts: IndexOptions;

  private readonly onReloaded: ((previousCachedPath: string) => void | Promise<void>) | undefined;
  private readonly onProblems: ((source: string, problems: string[]) => void) | undefined;
  /** What to call a project, by its own file. */
  private readonly label: (source: string) => string;

  /**
   * `onReloaded` runs after a reload swaps in a new cached copy, with the path of the copy it replaced; `reload` waits
   * for it, so what it releases is released when the reload command returns.
   */
  constructor(
    cacheDir: string,
    indexOpts: IndexOptions,
    onReloaded?: (previousCachedPath: string) => void | Promise<void>,
    onProblems?: (source: string, problems: string[]) => void,
    onChange?: (change: GrammarChange) => void,
    label: (source: string) => string = (source) => basename(source, ".fwdata"),
  ) {
    this.label = label;
    this.tracker = new GrammarChangeTracker({
      isStale: async () => (await this.project?.isStale()) ?? false,
      settled: async (ms) => (await this.project?.settled(ms)) ?? true,
      now: () => Date.now(),
      settleMs: SETTLE_MS,
      onChange: (c) => {
        this.reloadPending = c.kind !== "current";
        onChange?.(c);
      },
    });
    this.onProblems = onProblems;
    this.cacheDir = cacheDir;
    this.indexOpts = indexOpts;
    this.onReloaded = onReloaded;
  }

  async open(fwdataPath: string): Promise<boolean> {
    try {
      // Picking the project already open keeps its copy while that copy is good: a new one would have another path,
      // after a reload, and the views would take it for a changed grammar (#644). Otherwise picking again retries.
      if (await this.holds(fwdataPath)) return true;
      await mkdir(this.cacheDir, { recursive: true });
      const handle = await openProject(fwdataPath, { cacheDir: this.cacheDir });
      this.index = await ProjectIndex.build(handle.cachedPath, this.indexOpts);
      this.project = handle;
      this.indexedFrom = handle.cachedPath;
      this.reloadFailed = false;
      this.tracker.reset();
      this.reportProblems(handle, this.index);
      this.watch(handle.sourcePath);
      this.startPolling();
      return true;
    } catch (e) {
      void vscode.window.showErrorMessage(`Vern: cannot open "${fwdataPath}": ${String(e)}`);
      return false;
    }
  }

  private async holds(fwdataPath: string): Promise<boolean> {
    const project = this.project;
    if (project?.sourcePath !== fwdataPath || this.reloadFailed) return false;
    if (this.tracker.state.kind !== "current" || this.indexedFrom !== project.cachedPath)
      return false;
    if (await project.isStale()) return false;
    return access(project.cachedPath).then(
      () => true,
      () => false,
    );
  }

  /** The state the status bar shows. */
  get change(): GrammarChange {
    return this.tracker.state;
  }

  /**
   * True when the project reloaded; a failure is shown to the user and returns false. The reload makes a new copy of
   * the project at a new path and reads nothing from the old one; while FieldWorks is still writing it loads nothing
   * and the status bar says so.
   */
  async reload(): Promise<boolean> {
    return (await this.tryReload()) === "reloaded";
  }

  async tryReload(): Promise<ReloadAttempt> {
    const project = this.project;
    if (!project) return "nothing-open";
    return this.tracker.reload(async () => {
      try {
        const previous = project.cachedPath;
        await project.refresh({ fresh: true });
        this.index = await ProjectIndex.build(project.cachedPath, this.indexOpts);
        this.indexedFrom = project.cachedPath;
        this.reportProblems(project, this.index);
        await this.onReloaded?.(previous);
        this.reloadFailed = false;
        return true;
      } catch (e) {
        this.reloadFailed = true;
        void vscode.window.showErrorMessage(
          `Vern: reload of ${this.label(project.sourcePath)} failed: ${String(e)}`,
        );
        return false;
      }
    });
  }

  private reportProblems(handle: ProjectHandle, index: ProjectIndex): void {
    this.onProblems?.(handle.sourcePath, [...handle.problems, ...index.problems()]);
  }

  /** Looks at the project's files now; a change shows on the status bar and nothing else happens. */
  async checkForChanges(): Promise<void> {
    if (!this.project) return;
    await this.tracker.check();
  }

  private watch(source: string): void {
    this.watcher?.dispose();
    this.watcher = watchProjectFolder(source, this.cacheDir, () => void this.checkForChanges());
  }

  private startPolling(): void {
    if (this.timer) return;
    // Where file events are unreliable (WSL, network drives) a light look while the window has focus catches the rest.
    this.timer = setInterval(() => {
      if (vscode.window.state.focused) void this.checkForChanges();
    }, POLL_MS);
    this.timer.unref();
  }

  /** Lets the open project go: no copy, index, watcher, poll or pending change is kept (#494). The files are not touched. */
  close(): void {
    this.dispose();
    this.project = undefined;
    this.index = undefined;
    this.reloadPending = false;
    this.tracker.reset();
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.watcher?.dispose();
    this.watcher = undefined;
  }
}
