export const DEBOUNCE_MS = 150;
/** A continuous writer (a build) must not hold results back for ever. */
export const MAX_WAIT_MS = 2000;

/** Trailing debounce; a burst longer than `maxWaitMs` still fires once that long after its first call. */
export function debounced(
  fn: () => void,
  delayMs = DEBOUNCE_MS,
  maxWaitMs = MAX_WAIT_MS,
): () => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  let first = 0;
  return () => {
    const now = Date.now();
    if (t) clearTimeout(t);
    else first = now;
    const wait = Math.min(delayMs, Math.max(0, first + maxWaitMs - now));
    t = setTimeout(() => {
      t = undefined;
      fn();
    }, wait);
  };
}

/** What the Guide's query results depend on changed: drop them now, show the new ones after one debounced refresh. */
export function queryRefresher(
  queryRuns: { workspaceChanged(): void },
  refresh: () => void,
): {
  workspaceChanged(): void;
  configurationChanged(e: { affectsConfiguration(section: string): boolean }): void;
} {
  const refreshQueries = debounced(refresh);
  const workspaceChanged = () => {
    queryRuns.workspaceChanged();
    refreshQueries();
  };
  return {
    workspaceChanged,
    configurationChanged(e) {
      if (e.affectsConfiguration("vern") || e.affectsConfiguration("files")) workspaceChanged();
    },
  };
}
