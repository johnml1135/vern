import { basename } from "node:path";
import type { CatalogProject } from "@vern/engine";
import type { ProjectHandle, ProjectIndex } from "@vern/fieldworks";

/** A project the router can send spans to: its cached copy (the pool key) and its index. */
export interface GrammarProject {
  /** Source `.fwdata` path as configured. */
  source: string;
  handle: Pick<ProjectHandle, "cachedPath" | "refresh" | "isStale" | "settled">;
  index: ProjectIndex;
}

/**
 * The name, own file and index of the project Vern reads at `project` (the open one when none is named). The name
 * and `source` are the project's own, never those of the copy.
 */
export function grammarNamed(
  project: string | undefined,
  open: { sourcePath: string; cachedPath: string } | undefined,
  openIndex: ProjectIndex | undefined,
  extras: readonly GrammarProject[],
): { name: string; source: string; index: ProjectIndex } | undefined {
  const named = (source: string, index: ProjectIndex) => ({
    name: basename(source, ".fwdata"),
    source,
    index,
  });
  if (!project || project === open?.cachedPath)
    return open && openIndex ? named(open.sourcePath, openIndex) : undefined;
  const p = extras.find((x) => x.handle.cachedPath === project);
  return p && named(p.source, p.index);
}

export interface GrammarProjectsDeps {
  open(source: string): Promise<{ handle: GrammarProject["handle"]; index: ProjectIndex }>;
  /** Rebuilds an index after a refresh moved the cached copy. */
  reindex(cachedPath: string): Promise<ProjectIndex>;
  /** Runs with the path of a cached copy a refresh replaced and the updated project entry, so its serve can be stopped and its answers cleared; a reload waits for it. */
  onReplaced?(previousCachedPath: string, project: GrammarProject): void | Promise<void>;
  /** Runs with the cached path of a project dropped from the setting, so its serve can be stopped. */
  onRemoved?(cachedPath: string): void;
  /** A project that cannot be opened is reported here and left out; the others still route. */
  onError?(source: string, error: unknown): void;
}

/**
 * The extra projects (`vern.grammarProjects`) a span can be routed to besides the open one (#21).
 * Each is opened once (a cached copy, L17, never the source) and kept on the copy it opened until the reload command makes a new one (#334, #336).
 */
export class GrammarProjects {
  readonly #deps: GrammarProjectsDeps;
  readonly #open = new Map<string, GrammarProject>();
  #chain: Promise<void> = Promise.resolve();

  constructor(deps: GrammarProjectsDeps) {
    this.#deps = deps;
  }

  /** Makes the open set equal `sources` (in order), opening new ones; an open one keeps its copy. */
  sync(sources: readonly string[]): Promise<GrammarProject[]> {
    // One at a time: an older run must not refresh a project or start a serve under a newer one.
    const run = this.#chain.then(() => this.#sync(sources));
    this.#chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * The reload command for one open project (#334, #336): it moves to a new copy of its source and is re-indexed;
   * nothing else does, `sync` keeps the copy it opened, so a changed file loads only when the person asks. A failure
   * is thrown for the caller to name; the other projects are untouched.
   */
  reloadProject(source: string): Promise<void> {
    const run = this.#chain.then(() => this.#reloadProject(source));
    this.#chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async #reloadProject(source: string): Promise<void> {
    const p = this.#open.get(source);
    if (!p) throw new Error(`${source} is not open`);
    const previous = p.handle.cachedPath;
    if (await p.handle.refresh({ fresh: true })) {
      p.index = await this.#deps.reindex(p.handle.cachedPath);
      await this.#deps.onReplaced?.(previous, p);
    }
  }

  async #sync(sources: readonly string[]): Promise<GrammarProject[]> {
    const wanted = [...new Set(sources.filter((s) => s !== ""))];
    for (const [source, p] of [...this.#open])
      if (!wanted.includes(source)) {
        this.#open.delete(source);
        this.#deps.onRemoved?.(p.handle.cachedPath);
      }
    const out: GrammarProject[] = [];
    for (const source of wanted) {
      try {
        let p = this.#open.get(source);
        if (!p) {
          p = { source, ...(await this.#deps.open(source)) };
          this.#open.set(source, p);
        }
        out.push(p);
      } catch (e) {
        this.#open.delete(source);
        this.#deps.onError?.(source, e);
      }
    }
    return out;
  }
}

/** The vernacular writing-system tags of a project, preferring live `ready.writingSystems` when supplied. */
export const vernacularOf = (
  index: Pick<ProjectIndex, "ws">,
  liveWs?: readonly { id: string; kind: "vern" | "analysis" }[],
): string[] => (liveWs ?? index.ws()).filter((w) => w.kind === "vern").map((w) => w.id);

/** The catalog the router reads: the open project first (it is the default), then the extras, skipping a second copy of the same project. */
export function catalogOf(
  open: { cachedPath: string; index: Pick<ProjectIndex, "ws"> } | undefined,
  extras: readonly GrammarProject[],
  wsOf?: (project: string) => readonly { id: string; kind: "vern" | "analysis" }[] | undefined,
): CatalogProject[] {
  const out: CatalogProject[] = [];
  if (open)
    out.push({
      project: open.cachedPath,
      vernacular: vernacularOf(open.index, wsOf?.(open.cachedPath)),
    });
  for (const p of extras)
    if (!out.some((c) => c.project === p.handle.cachedPath))
      out.push({
        project: p.handle.cachedPath,
        vernacular: vernacularOf(p.index, wsOf?.(p.handle.cachedPath)),
      });
  return out;
}

/** What a reading routes words by: a view reads again when this changes. */
export const routingOf = (catalog: readonly CatalogProject[]) =>
  JSON.stringify(catalog.map((c) => [c.project, c.vernacular]));

/** True when the open projects differ from the last call: one added, removed, or re-indexed by a reload. */
export function openSetChanges(): (open: readonly { index: object }[]) => boolean {
  let last: readonly object[] = [];
  return (open) => {
    const now = open.map((p) => p.index);
    const changed = now.length !== last.length || now.some((x, i) => x !== last[i]);
    last = now;
    return changed;
  };
}
