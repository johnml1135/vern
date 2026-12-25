import { fail } from "../internal/util.ts";
import type { Result, ScreenObject } from "../types.ts";
import { compileQuery } from "./query.ts";
import { type MsaRestriction, resolveQueryWithSupplied } from "./resolve.ts";
import { traceWord } from "./search.ts";
import type { WorkspaceDeps, WorkspaceHit } from "./workspace.ts";

/** The hits that still need a trace: confirmed, and not yet traced (#284). */
export const needsTrace = (h: WorkspaceHit): boolean => h.answer === "confirmed" && !!h.untraced;

/**
 * Traces the given hits, one serve call each, and fills in their `analyses`. A search settles every survivor
 * untraced (a trace costs about 40 times a parse), so a row is traced only when it is shown or exported (#284).
 * `depsFor` gives the engine and lexicon of a hit's project (the routed search's `depsFor`, or the one open
 * project when `project` is undefined). Hits already traced are skipped. A failed trace leaves the hit confirmed with
 * no morph line, as at the search's end before. Returns how many were traced; a cancel is the `cancelled` error
 * and keeps what was traced so far. `onProgress(done, total)` is told after each trace (#322).
 */
export async function traceHits(
  depsFor: (project: string | undefined) => Promise<Result<WorkspaceDeps>>,
  query: unknown,
  hits: readonly WorkspaceHit[],
  signal?: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<Result<number>> {
  const total = hits.filter(needsTrace).length;
  const lanes = new Map<
    string | undefined,
    { deps: WorkspaceDeps; objects: ScreenObject[]; restrict: MsaRestriction }
  >();
  let traced = 0;
  for (const hit of hits) {
    const untraced = hit.untraced;
    if (!untraced || hit.answer !== "confirmed") continue;
    if (signal?.aborted) return fail("cancelled", "trace cancelled");
    let lane = lanes.get(hit.project);
    if (!lane) {
      const d = await depsFor(hit.project);
      if (!d.ok) return d;
      const resolved = await resolveQueryWithSupplied(query, d.value, signal);
      if (!resolved.ok) return resolved;
      const objects = compileQuery(resolved.value.query);
      if (!objects.ok) return objects;
      lane = { deps: d.value, objects: objects.value, restrict: resolved.value.restrict };
      lanes.set(hit.project, lane);
    }
    const r = await traceWord(lane.deps, lane.objects, untraced.form, {
      ...(signal ? { signal } : {}),
      restrict: lane.restrict,
      casePolicy: "written-then-lower",
    });
    if (!r.ok) return r;
    hit.analyses = r.value;
    delete hit.untraced;
    traced++;
    onProgress?.(traced, total);
  }
  return { ok: true, value: traced };
}
