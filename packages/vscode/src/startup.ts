/**
 * Vern starts with VS Code and does nothing until a project is chosen (#482). Two small pieces hold the rule:
 * `projectChosen` says whether there is something PanGloss could load, and `ProjectScoped` owns everything that
 * runs only then (watchers, the poll, status items, the PanGloss-facing notices), so a feature never carries a
 * "has a project" condition of its own for something it starts.
 */

/**
 * The one rule: the workspace's saved project, or any project listed in `vern.grammarProjects`. A workspace that was
 * closed (#494) has none until a project is chosen again, whatever the setting lists: the setting belongs to the
 * person or team who wrote it and is never edited, so the close is remembered in the workspace's own state.
 */
export function projectChosen(
  saved: string | undefined,
  grammarProjects: readonly string[] | undefined,
  closed = false,
): boolean {
  if (closed) return false;
  return Boolean(saved?.trim()) || (grammarProjects ?? []).some((p) => p.trim() !== "");
}

export interface Stoppable {
  dispose(): void;
}

/**
 * The set of things that exist only while a project is chosen. `update(true)` starts them once (calling it again
 * does nothing); `update(false)` stops them all, in reverse order, and a later `update(true)` starts a fresh set.
 * `dispose()` is the end: it stops them and nothing starts again, so a pick or a settings change that finishes
 * after the extension is closed cannot restart the set. If starting throws part-way, what was already made is
 * disposed and the error goes on.
 */
export class ProjectScoped implements Stoppable {
  private live: Stoppable[] | undefined;
  private ended = false;
  private readonly start: (add: (d: Stoppable) => void) => void;

  /** `start` registers each piece with `add` as it makes it, so a failure part-way can undo the pieces made. */
  constructor(start: (add: (d: Stoppable) => void) => void) {
    this.start = start;
  }

  get running(): boolean {
    return this.live !== undefined;
  }

  update(chosen: boolean): void {
    if (this.ended) return;
    if (!chosen) {
      this.stop();
      return;
    }
    if (this.live) return;
    const made: Stoppable[] = [];
    try {
      this.start((d) => made.push(d));
    } catch (e) {
      for (const d of made.reverse()) d.dispose();
      throw e;
    }
    this.live = made;
  }

  /** No project is chosen: stop everything; a later choice starts again. */
  private stop(): void {
    const live = this.live;
    this.live = undefined;
    for (const d of (live ?? []).reverse()) d.dispose();
  }

  /** The end: stop everything and never start again. */
  dispose(): void {
    this.ended = true;
    this.stop();
  }
}
