/**
 * What a reload of the open grammar (#327) must forget, in one place and free of VS Code so a test can fill each
 * cache and prove it is empty afterwards. Add any new per-project memo here, and a row to the table test.
 */
export interface ReloadTargets {
  /** Stops the serve of the old copy; its caching engine memo goes with it. */
  engine: { release(project: string): Promise<void> };
  /**
   * Coordinates clearing per-project workspace inputs (`word-lists`, `text-policy`) and any attached
   * `rootsCache`, `listRefusals`, and `lexiconNotices` collaborators.
   */
  workspaceInputs: { clearProject(project: string): void };
  spell: { clearCaches(): void };
  search: { reset(): void };
  analysis: { invalidate(): void } | undefined;
  openDocs?: { invalidate(): void } | undefined;
  /** Tells every view the project changed (Words, Root finder, Build a Word, languages, spell recheck). */
  announce(): void;
}

export async function reloadGrammar(t: ReloadTargets, previousCachedPath: string): Promise<void> {
  await t.engine.release(previousCachedPath);
  t.workspaceInputs.clearProject(previousCachedPath);
  t.spell.clearCaches();
  t.search.reset();
  t.analysis?.invalidate();
  t.openDocs?.invalidate();
  t.announce();
}
