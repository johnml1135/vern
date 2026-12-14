/** Which findings of a large document VS Code is given as diagnostics, and stepping through all of them (#283). Pure: no `vscode`. */
import type { Span } from "./spell-ranges.ts";

/**
 * Findings handed to VS Code for one document. The extension host truncates every DiagnosticCollection to 1,000
 * diagnostics per file (`_maxDiagnosticsPerFile`, extHostDiagnostics.ts, keeping the first 1,000 in array order and adding
 * a "Not showing N further diagnostics" marker) and stops syncing a batch once it passes 1,100 markers across the uris
 * changed in one tick (`_maxDiagnosticsTotal`); the editor's own 5,000-per-file limit is downstream and never reached. So
 * a long list is marked only near its top unless Vern gives VS Code just the findings nearest what the user is looking at,
 * and gives it fewer than 1,000. 900 leaves room for the host's "further diagnostics" marker and is far more than a
 * screen holds.
 */
export const MARKER_WINDOW = 900;

/** Markers Vern gives VS Code across all its big documents in one batch: under the host's 1,100 per sync. */
export const BATCH_BUDGET = 1000;

/** The window of each of `docs` big documents (more findings than fit), so together they stay within `BATCH_BUDGET`. */
export function windowLimit(docs: number): number {
  return Math.max(50, Math.min(MARKER_WINDOW, Math.floor(BATCH_BUDGET / Math.max(1, docs))));
}

/** A finding's place in the document. */
export interface Placed {
  start: number;
  end: number;
}

/** Index of the first finding whose `end` is past `offset` (findings are sorted by start and do not overlap). */
function firstEndingAfter(findings: readonly Placed[], offset: number): number {
  let lo = 0;
  let hi = findings.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((findings[mid] as Placed).end > offset) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Index of the first finding that starts at or after `offset`. */
function firstStartingFrom(findings: readonly Placed[], offset: number): number {
  let lo = 0;
  let hi = findings.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((findings[mid] as Placed).start >= offset) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * The indexes (ascending) of the findings to publish: all of them when they fit in `limit`, else the ones inside the
 * `visible` spans (offsets, every visible editor's ranges) and then the ones nearest to them, before and after each span
 * in turn, until `limit` are chosen. A span holding more than `limit` findings gives its first ones. `findings` must be
 * sorted by `start`.
 */
export function windowIndexes(
  findings: readonly Placed[],
  visible: readonly Span[],
  limit = MARKER_WINDOW,
): number[] {
  if (findings.length <= limit) return findings.map((_, i) => i);
  // Each span's run of findings is [lo, hi); an empty run sits where the span would be.
  const runs = visible
    .filter(([a, b]) => b > a)
    .map(
      ([a, b]) =>
        [firstEndingAfter(findings, a), firstStartingFrom(findings, b)] as [number, number],
    );
  if (runs.length === 0) runs.push([0, 0]);
  const chosen = new Set<number>();
  for (const [lo, hi] of runs) for (let i = lo; i < hi && chosen.size < limit; i++) chosen.add(i);
  for (let r = 1; chosen.size < limit; r++) {
    let grew = false;
    for (const [lo, hi] of runs) {
      for (const i of [lo - r, hi + r - 1]) {
        if (i >= 0 && i < findings.length && chosen.size < limit && !chosen.has(i)) {
          chosen.add(i);
          grew = true;
        }
      }
    }
    // Every run reached both ends of the findings, or only chosen ones are left.
    if (!grew && runs.every(([lo, hi]) => lo - r < 0 && hi + r - 1 >= findings.length)) break;
  }
  return [...chosen].sort((p, q) => p - q);
}

/** The next finding after `offset` (the one starting after it), or `undefined` when there is none. */
export function nextFinding<T extends Placed>(
  findings: readonly T[],
  offset: number,
): T | undefined {
  return findings[firstStartingFrom(findings, offset + 1)];
}

/** The finding before `offset` (the last one starting before it), or `undefined` when there is none. */
export function previousFinding<T extends Placed>(
  findings: readonly T[],
  offset: number,
): T | undefined {
  return findings[firstStartingFrom(findings, offset) - 1];
}
