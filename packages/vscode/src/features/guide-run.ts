// Running a Guide's checks and queries on the person's say-so (#250). A Guide never starts an engine by itself (no
// surprise download or memory); the "Run checks" action does. Pure (no `vscode` import) so it is unit-tested.
import { type CatalogProject, queryOfRunLine } from "@vern/engine";
import { type FwmdDocument, fenceValues, type GuideRead, glossBlocks } from "@vern/fwmd";
import type { GuideQueryResult } from "@vern/ui/host";
import { blockLanguages, projectFor } from "./guide-routing.ts";
import { blockStartLines } from "./guide-sync.ts";

export type RunPlan =
  /** Nothing in the Guide needs an engine (no example, no query Vern can run). */
  | { state: "nothing" }
  | { state: "no-project" }
  /** Examples or queries exist, but no project has their language. */
  | { state: "no-grammar" }
  | { state: "ready"; projects: string[] };

/** True for a `motif-query` block whose run line Vern can compile; the others are never run, so never offered. */
export const runnableQuery = (b: FwmdDocument["blocks"][number]): boolean => {
  if (b.kind !== "fence" || b.fence !== "motif-query") return false;
  const run = fenceValues(b, "run")[0];
  return run !== undefined && queryOfRunLine(run).ok;
};

/**
 * The projects whose engines the Guide needs: each example's project by its word line's languages, each runnable
 * query's by the Guide's vernacular, chosen as the checks and queries choose them.
 */
export function runPlan(
  doc: FwmdDocument,
  catalog: readonly CatalogProject[],
  defaultProject: string | undefined,
): RunPlan {
  const languageSets: (readonly string[])[] = [];
  // Every example (a gloss at the top, in a group or in a list item) and every other top-level block.
  const examples = glossBlocks(doc).map((g) => g.gloss);
  const others = doc.blocks.filter(
    (x) => x.kind !== "gloss" && x.kind !== "example" && x.kind !== "list",
  );
  for (const b of [...examples, ...others]) {
    const languages = b.kind === "fence" && !runnableQuery(b) ? undefined : blockLanguages(doc, b);
    if (languages) languageSets.push(languages);
  }
  if (languageSets.length === 0) return { state: "nothing" };
  if (catalog.length === 0) return { state: "no-project" };
  const projects = new Set<string>();
  for (const languages of languageSets) {
    const project = projectFor(languages, catalog, defaultProject);
    if (project) projects.add(project);
  }
  return projects.size === 0
    ? { state: "no-grammar" }
    : { state: "ready", projects: [...projects] };
}

export interface RunOutcome {
  /** The projects whose engines are ready now. */
  started: string[];
  /** The projects that did not start; the host has said why. */
  failed: string[];
}

/** Starts each project's engine (the host's `start`, which reports its own failures) and says which did. */
export async function startEngines(
  projects: readonly string[],
  start: (project: string) => Promise<boolean>,
): Promise<RunOutcome> {
  const results = await Promise.all(projects.map(async (p) => [p, await start(p)] as const));
  return {
    started: results.filter(([, ok]) => ok).map(([p]) => p),
    failed: results.filter(([, ok]) => !ok).map(([p]) => p),
  };
}

export interface GuideLens {
  /** Zero-based line the lens sits above. */
  line: number;
  kind: "checks" | "query";
  title: string;
  tooltip: string;
}

const COUNTS = (r: Extract<GuideQueryResult, { state: "done" }>): string =>
  `${r.counts.confirmed} confirmed, ${r.counts.maybe} maybe, ${r.counts.undecided} undecided`;

/**
 * The CodeLenses of a Guide: "Run checks" on its first line when it has an example or a query Vern runs, and "Run
 * query" above each such query (with its last result when one is known). A query Vern does not run, a Motif corpus
 * query, gets none: an action that can never succeed would be a lie.
 */
export function guideLenses(
  text: string,
  doc: FwmdDocument,
  results: readonly GuideQueryResult[] = [],
): GuideLens[] {
  const starts = blockStartLines(text, doc.blocks);
  const out: GuideLens[] = [];
  const queries = doc.blocks.flatMap((b, i) => (runnableQuery(b) ? [i] : []));
  const examples = glossBlocks(doc).length;
  if (examples + queries.length === 0) return out;
  const what = [
    examples > 0 ? `${examples} example${examples === 1 ? "" : "s"}` : "",
    queries.length > 0 ? `${queries.length} quer${queries.length === 1 ? "y" : "ies"}` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  out.push({
    line: 0,
    kind: "checks",
    title: "$(play) Run checks",
    tooltip: `Start the project's engine if it is not running, then check ${what} (read only; nothing is written to the project)`,
  });
  for (const block of queries) {
    const r = results.find((x) => x.block === block);
    out.push({
      line: starts[block] ?? 0,
      kind: "query",
      title: r?.state === "done" ? `$(play) Run query: ${COUNTS(r)}` : "$(play) Run query",
      tooltip:
        "Start the project's engine if it is not running, then run this query over the workspace files (read only)",
    });
  }
  return out;
}

/**
 * The lenses of a Guide as read from a file (`readGuide`): an export's blocks come from converted text, so each query
 * lens is mapped back to the line of the fence in the file the editor shows.
 */
export function readGuideLenses(
  read: GuideRead,
  results: readonly GuideQueryResult[] = [],
): GuideLens[] {
  return guideLenses(read.text, read.document, results).map((l) =>
    l.kind === "query" ? { ...l, line: read.sourceLine(l.line) } : l,
  );
}
