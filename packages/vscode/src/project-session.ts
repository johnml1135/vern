import { mkdir } from "node:fs/promises";
import { basename } from "node:path";
import { type IndexOptions, openProject, type ProjectHandle, ProjectIndex } from "@vern/fieldworks";
import * as vscode from "vscode";

const POLL_MS = 5000;

/**
 * Holds the open project's cached copy and index. FieldWorks re-saves the source; we notice by
 * mtime and ask the user to Reload (L5) rather than rebuilding under their cursor.
 */
export class ProjectSession implements vscode.Disposable {
  project: ProjectHandle | undefined;
  index: ProjectIndex | undefined;
  reloadPending = false;
  private timer: NodeJS.Timeout | undefined;
  private readonly cacheDir: string;
  private readonly indexOpts: IndexOptions;

  private readonly onReloaded: ((previousCachedPath: string) => void | Promise<void>) | undefined;
  private readonly onProblems: ((name: string, problems: string[]) => void) | undefined;

  /**
   * `onReloaded` runs after a reload swaps in a new cached copy, with the path of the copy it replaced; `reload` waits
   * for it, so what it releases is released when the reload command returns.
   */
  constructor(
    cacheDir: string,
    indexOpts: IndexOptions,
    onReloaded?: (previousCachedPath: string) => void | Promise<void>,
    onProblems?: (name: string, problems: string[]) => void,
  ) {
    this.onProblems = onProblems;
    this.cacheDir = cacheDir;
    this.indexOpts = indexOpts;
    this.onReloaded = onReloaded;
  }

  async open(fwdataPath: string): Promise<boolean> {
    try {
      await mkdir(this.cacheDir, { recursive: true });
      const handle = await openProject(fwdataPath, { cacheDir: this.cacheDir });
      this.index = await ProjectIndex.build(handle.cachedPath, this.indexOpts);
      this.project = handle;
      this.reloadPending = false;
      this.reportProblems(handle, this.index);
      this.startPolling();
      return true;
    } catch (e) {
      void vscode.window.showErrorMessage(`Vern: cannot open "${fwdataPath}": ${String(e)}`);
      return false;
    }
  }

  /** True when the project reloaded; a failure is shown to the user and returns false. */
  async reload(): Promise<boolean> {
    if (!this.project) return false;
    try {
      const previous = this.project.cachedPath;
      await this.project.refresh();
      this.index = await ProjectIndex.build(this.project.cachedPath, this.indexOpts);
      this.reloadPending = false;
      this.reportProblems(this.project, this.index);
      await this.onReloaded?.(previous);
      return true;
    } catch (e) {
      void vscode.window.showErrorMessage(`Vern: reload failed: ${String(e)}`);
      return false;
    }
  }

  private reportProblems(handle: ProjectHandle, index: ProjectIndex): void {
    this.onProblems?.(basename(handle.sourcePath), [...handle.problems, ...index.problems()]);
  }

  async checkForChanges(): Promise<void> {
    if (!this.project || this.reloadPending) return;
    try {
      if (!(await this.project.isStale())) return;
    } catch {
      return; // Source briefly missing while FieldWorks saves; the next poll retries.
    }
    this.reloadPending = true;
    const choice = await vscode.window.showInformationMessage(
      "The FieldWorks project changed on disk.",
      "Reload",
    );
    if (choice === "Reload") await this.reload();
    // Dismissed: stays pending, and the Reload Project command still works.
  }

  private startPolling(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.checkForChanges(), POLL_MS);
    this.timer.unref();
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
