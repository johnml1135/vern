import type { PanGlossEngine } from "../engine.ts";
import { fail } from "../internal/util.ts";
import type { Analysis, ReadingMorph, Result } from "../types.ts";
import type { WorkspaceDeps, WorkspaceHit } from "./workspace.ts";

/** The hits that still need a trace: confirmed, and not yet traced (#284). */
export const needsTrace = (h: WorkspaceHit): boolean => h.answer === "confirmed" && !!h.untraced;

const id = (s: string | undefined): string => (s ?? "").toLowerCase();

/** Whether a traced analysis is one of the readings PanGloss said satisfy the query: the same morph ids in order. */
const isReading = (a: Analysis, reading: readonly ReadingMorph[]): boolean =>
  a.morphs.length === reading.length &&
  a.morphs.every((m, i) => {
    const r = reading[i] as ReadingMorph;
    return (
      id(m.formId) === id(r.form) &&
      id(m.msaId) === id(r.msa) &&
      id(m.inflTypeId) === id(r.inflType) &&
      id(m.suppliedEntry) === id(r.suppliedEntry)
    );
  });

/**
 * The traced analyses of a word that are among `readings`: the headwords and glosses a result row shows (#284).
 * A failed trace is an empty list (the word stays confirmed with no morph line); a cancel is the `cancelled` error.
 */
export async function traceWord(
  engine: Pick<PanGlossEngine, "analyze">,
  wordform: string,
  readings: readonly (readonly ReadingMorph[])[],
  signal?: AbortSignal,
): Promise<Result<Analysis[]>> {
  const traced = await engine.analyze(wordform, {
    detail: "full",
    lane: "background",
    casePolicy: "written-then-lower",
    ...(signal ? { signal } : {}),
  });
  if (signal?.aborted) return fail("cancelled", "search cancelled");
  return {
    ok: true,
    value: traced.ok
      ? traced.value.analyses.filter((a) => readings.some((r) => isReading(a, r)))
      : [],
  };
}

/**
 * Traces the given hits, one serve call each, and fills in their `analyses`. A search settles every word untraced
 * (a trace costs about 40 times a parse), so a row is traced only when it is shown or exported (#284). `depsFor`
 * gives the engine of a hit's project (the routed search's `depsFor`, or the one open project when `project` is
 * undefined). Hits already traced are skipped. A failed trace leaves the hit confirmed with no morph line.
 * Returns how many were traced; a cancel is the `cancelled` error and keeps what was traced so far.
 * `onProgress(done, total)` is told after each trace (#322).
 */
export async function traceHits(
  depsFor: (project: string | undefined) => Promise<Result<WorkspaceDeps>>,
  hits: readonly WorkspaceHit[],
  signal?: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<Result<number>> {
  const total = hits.filter(needsTrace).length;
  const lanes = new Map<string | undefined, WorkspaceDeps>();
  let traced = 0;
  for (const hit of hits) {
    const untraced = hit.untraced;
    if (!untraced || hit.answer !== "confirmed") continue;
    if (signal?.aborted) return fail("cancelled", "trace cancelled");
    let deps = lanes.get(hit.project);
    if (!deps) {
      const d = await depsFor(hit.project);
      if (!d.ok) return d;
      deps = d.value;
      lanes.set(hit.project, deps);
    }
    const r = await traceWord(deps.engine, untraced.form, untraced.readings, signal);
    if (!r.ok) return r;
    hit.analyses = r.value;
    delete hit.untraced;
    traced++;
    onProgress?.(traced, total);
  }
  return { ok: true, value: traced };
}
