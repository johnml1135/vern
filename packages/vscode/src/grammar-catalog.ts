import type { CatalogProject } from "@vern/engine";
import type { ProjectHandle, ProjectIndex } from "@vern/fieldworks";

/** A project the router can send spans to: its cached copy (the pool key) and its index. */
export interface GrammarProject {
  /** Source `.fwdata` path as configured. */
  source: string;
  handle: Pick<ProjectHandle, "cachedPath" | "refresh">;
  index: ProjectIndex;
}

export interface GrammarProjectsDeps {
  open(source: string): Promise<{ handle: GrammarProject["handle"]; index: ProjectIndex }>;
  /** Rebuilds an index after a refresh moved the cached copy. */
  reindex(cachedPath: string): Promise<ProjectIndex>;
  /** Runs with the path of a cached copy a refresh replaced, so its serve can be stopped. */
  onReplaced?(previousCachedPath: string): void;
  /** Runs with the cached path of a project dropped from the setting, so its serve can be stopped. */
  onRemoved?(cachedPath: string): void;
  /** A project that cannot be opened is reported here and left out; the others still route. */
  onError?(source: string, error: unknown): void;
}

/**
 * The extra projects (`vern.grammarProjects`) a span can be routed to besides the open one (#21).
 * Each is opened once (a cached copy, L17, never the source) and kept on the copy it opened until the reload command makes a new one (#334).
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
   * The reload command: every open project moves to a new copy of its source (#334). Nothing else does; `sync`
   * keeps the copy it opened, so a changed file loads only when the person asks.
   */
  reload(sources: readonly string[]): Promise<GrammarProject[]> {
    const run = this.#chain.then(() => this.#reload(sources));
    this.#chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async #reload(sources: readonly string[]): Promise<GrammarProject[]> {
    const out = await this.#sync(sources);
    for (const p of out) {
      try {
        const previous = p.handle.cachedPath;
        if (await p.handle.refresh({ fresh: true })) {
          p.index = await this.#deps.reindex(p.handle.cachedPath);
          this.#deps.onReplaced?.(previous);
        }
      } catch (e) {
        this.#deps.onError?.(p.source, e);
      }
    }
    return out;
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

/** The vernacular writing-system tags of a project's index. */
export const vernacularOf = (index: Pick<ProjectIndex, "ws">): string[] =>
  index
    .ws()
    .filter((w) => w.kind === "vern")
    .map((w) => w.id);

/** The catalog the router reads: the open project first (it is the default), then the extras, skipping a second copy of the same project. */
export function catalogOf(
  open: { cachedPath: string; index: Pick<ProjectIndex, "ws"> } | undefined,
  extras: readonly GrammarProject[],
): CatalogProject[] {
  const out: CatalogProject[] = [];
  if (open) out.push({ project: open.cachedPath, vernacular: vernacularOf(open.index) });
  for (const p of extras)
    if (!out.some((c) => c.project === p.handle.cachedPath))
      out.push({ project: p.handle.cachedPath, vernacular: vernacularOf(p.index) });
  return out;
}
