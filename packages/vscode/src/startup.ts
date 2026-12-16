/**
 * Vern starts with VS Code and does nothing until a project is chosen (#482). Two small pieces hold the rule:
 * `projectChosen` says whether there is something PanGloss could load, and `ProjectScoped` owns everything that
 * runs only then (watchers, the poll, status items, the PanGloss-facing notices), so a feature never carries a
 * "has a project" condition of its own for something it starts.
 */

/** The one rule: the workspace's saved project, or any project listed in `vern.grammarProjects`. */
export function projectChosen(
  saved: string | undefined,
  grammarProjects: readonly string[] | undefined,
): boolean {
  return Boolean(saved?.trim()) || (grammarProjects ?? []).some((p) => p.trim() !== "");
}

export interface Stoppable {
  dispose(): void;
}

/**
 * The set of things that exist only while a project is chosen. `update(true)` starts them once (calling it again
 * does nothing); `update(false)` disposes every one, in reverse order, and a later `update(true)` starts a fresh set.
 */
export class ProjectScoped implements Stoppable {
  private live: Stoppable[] | undefined;

  private readonly start: () => Stoppable[];

  constructor(start: () => Stoppable[]) {
    this.start = start;
  }

  get running(): boolean {
    return this.live !== undefined;
  }

  update(chosen: boolean): void {
    if (chosen && !this.live) this.live = this.start();
    else if (!chosen) this.dispose();
  }

  dispose(): void {
    const live = this.live;
    this.live = undefined;
    for (const d of (live ?? []).reverse()) d.dispose();
  }
}
