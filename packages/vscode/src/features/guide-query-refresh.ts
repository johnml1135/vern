export const DEBOUNCE_MS = 150;
/** A continuous writer (a build) must not hold results back for ever. */
export const MAX_WAIT_MS = 2000;

/**
 * Trailing debounce; a burst longer than `maxWaitMs` still fires once that long after its first call. Every
 * debounce in the Guide shares that maximum wait on purpose, per-document changes included. `cancel` drops a pending call.
 */
export function debounced(
  fn: () => void,
  delayMs = DEBOUNCE_MS,
  maxWaitMs = MAX_WAIT_MS,
): (() => void) & { cancel(): void } {
  let t: ReturnType<typeof setTimeout> | undefined;
  let first = 0;
  const call = () => {
    const now = Date.now();
    if (t) clearTimeout(t);
    else first = now;
    const wait = Math.min(delayMs, Math.max(0, first + maxWaitMs - now));
    t = setTimeout(() => {
      t = undefined;
      fn();
    }, wait);
  };
  call.cancel = () => {
    if (t) clearTimeout(t);
    t = undefined;
  };
  return call;
}

/** What the Guide's query results depend on changed: drop them now, show the new ones after one debounced refresh. */
export function queryRefresher(
  queryRuns: { workspaceChanged(): void },
  refresh: () => void,
): {
  workspaceChanged(): void;
  configurationChanged(e: { affectsConfiguration(section: string): boolean }): void;
  /** Cancels a pending refresh, so nothing fires after deactivation. */
  dispose(): void;
} {
  const refreshQueries = debounced(refresh);
  const workspaceChanged = () => {
    queryRuns.workspaceChanged();
    refreshQueries();
  };
  return {
    workspaceChanged,
    dispose: () => refreshQueries.cancel(),
    configurationChanged(e) {
      if (e.affectsConfiguration("vern") || e.affectsConfiguration("files")) workspaceChanged();
    },
  };
}

/** A Guide this long has whole-document work too heavy to run during typing (#264). */
export const LARGE_GUIDE_LINES = 50_000;
/** How long a very large Guide must be left alone before its diagnostics and problems are refreshed. */
export const LARGE_IDLE_MS = 1500;

/** Refresh timing for a document: the usual debounce with a maximum wait, or idle-only for a very large one. */
export function refreshTimings(lineCount: number): { delayMs: number; maxWaitMs: number } {
  return lineCount >= LARGE_GUIDE_LINES
    ? { delayMs: LARGE_IDLE_MS, maxWaitMs: Number.POSITIVE_INFINITY }
    : { delayMs: DEBOUNCE_MS, maxWaitMs: MAX_WAIT_MS };
}
