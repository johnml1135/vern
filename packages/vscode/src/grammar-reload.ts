/**
 * What a reload of the open grammar (#327) must forget, in one place and free of VS Code so a test can fill each
 * cache and prove it is empty afterwards. Add any new per-project memo here, and a row to the table test.
 */
export interface ReloadTargets {
  /** Stops the serve of the old copy; its caching engine memo goes with it. */
  engine: { release(project: string): Promise<void> };
  lexiconNotices: { forget(project: string): void };
  listRefusals: { forget(project: string): void };
  spell: { clearCaches(): void };
  search: { reset(): void };
  buildWord?: { reset(): void } | undefined;
  analysis: { invalidate(): void } | undefined;
  openDocs?: { invalidate(): void } | undefined;
  /** Tells every view the project changed (Words, Root finder, languages, spell recheck). */
  announce(): void;
}

/** What letting go of an added project (Remove, or the setting) must forget. */
export async function releaseGrammar(
  t: Pick<ReloadTargets, "engine" | "lexiconNotices">,
  cachedPath: string,
): Promise<void> {
  await t.engine.release(cachedPath);
  // After the release: a serve still starting can report a refusal until then.
  t.lexiconNotices.forget(cachedPath);
}

export async function reloadGrammar(t: ReloadTargets, previousCachedPath: string): Promise<void> {
  await releaseGrammar(t, previousCachedPath);
  t.listRefusals.forget(previousCachedPath);
  t.spell.clearCaches();
  t.search.reset();
  t.buildWord?.reset();
  t.analysis?.invalidate();
  t.openDocs?.invalidate();
  t.announce();
}
