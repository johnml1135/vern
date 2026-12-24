/**
 * Whether the open project changed in FieldWorks since Vern read it (#327), free of VS Code. A change is only
 * noted; reloading is the person's choice, and it waits until FieldWorks has stopped writing.
 */
export type GrammarChange =
  | { kind: "current" }
  /** The project or its writing-system files changed on disk at `since` (ms since the epoch). */
  | { kind: "changed"; since: number }
  /** A reload was asked for while FieldWorks was still writing; nothing was loaded. */
  | { kind: "writing"; since: number };

export interface GrammarChangeDeps {
  /** True when the project or its writing-system files differ from what Vern read. */
  isStale(): Promise<boolean>;
  /** True when they stayed the same for `waitMs`. */
  settled(waitMs: number): Promise<boolean>;
  now(): number;
  /** How long the files must stay unchanged before a reload reads them (ms). */
  settleMs: number;
  onChange(change: GrammarChange): void;
}

export type ReloadAttempt = "reloaded" | "writing" | "failed" | "nothing-open";

export class GrammarChangeTracker {
  #state: GrammarChange = { kind: "current" };
  /** The reload in flight: a second click joins it instead of starting another copy. */
  #running: Promise<ReloadAttempt> | undefined;
  readonly #deps: GrammarChangeDeps;

  constructor(deps: GrammarChangeDeps) {
    this.#deps = deps;
  }

  get state(): GrammarChange {
    return this.#state;
  }

  /** Looks at the files now. A change keeps the time it was first seen. */
  async check(): Promise<void> {
    if (this.#state.kind !== "current") return;
    let stale: boolean;
    try {
      stale = await this.#deps.isStale();
    } catch {
      return; // The file is briefly missing while FieldWorks saves; the next look retries.
    }
    if (stale) this.#set({ kind: "changed", since: this.#deps.now() });
  }

  /** Reloads through `reload` once the files have settled; a half-written file is never loaded. */
  reload(reload: () => Promise<boolean>): Promise<ReloadAttempt> {
    this.#running ??= this.#reload(reload).finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #reload(reload: () => Promise<boolean>): Promise<ReloadAttempt> {
    const since = this.#state.kind === "current" ? this.#deps.now() : this.#state.since;
    if (!(await this.#deps.settled(this.#deps.settleMs))) {
      this.#set({ kind: "writing", since });
      return "writing";
    }
    if (!(await reload())) return "failed";
    this.#set({ kind: "current" });
    return "reloaded";
  }

  /** A different project was opened: what was noted about the old one no longer applies. */
  reset(): void {
    this.#set({ kind: "current" });
  }

  #set(next: GrammarChange): void {
    const same = next.kind === this.#state.kind;
    this.#state = next;
    if (!same) this.#deps.onChange(next);
  }
}

/** A grammar project the set watches: its source path and the two questions the tracker asks of its files. */
export interface TrackedProject {
  source: string;
  isStale(): Promise<boolean>;
  settled(waitMs: number): Promise<boolean>;
}

export interface ProjectChange {
  source: string;
  change: GrammarChange;
}

/**
 * One tracker per extra grammar project (`vern.grammarProjects`, #336), each noting its own change and waiting for
 * its own files to settle. The open project has its own tracker in `ProjectSession`; the host lists both on the
 * status bar and reloads them with `reloadChanged`.
 */
export class GrammarChangeSet {
  readonly #trackers = new Map<string, GrammarChangeTracker>();
  readonly #deps: { now(): number; settleMs: number; onChange(): void };

  constructor(deps: { now(): number; settleMs: number; onChange(): void }) {
    this.#deps = deps;
  }

  /** Makes the watched projects equal `projects`: a new one starts current, a kept one keeps what was noted, a gone one is forgotten. */
  sync(projects: readonly TrackedProject[]): void {
    const wanted = new Set(projects.map((p) => p.source));
    let dropped = false;
    for (const source of [...this.#trackers.keys()])
      if (!wanted.has(source)) {
        this.#trackers.delete(source);
        dropped = true;
      }
    for (const p of projects)
      if (!this.#trackers.has(p.source))
        this.#trackers.set(
          p.source,
          new GrammarChangeTracker({
            isStale: () => p.isStale(),
            settled: (ms) => p.settled(ms),
            now: this.#deps.now,
            settleMs: this.#deps.settleMs,
            onChange: () => this.#deps.onChange(),
          }),
        );
    if (dropped) this.#deps.onChange();
  }

  /** The projects whose files changed since Vern read them, in the order they were added. */
  get changes(): ProjectChange[] {
    return [...this.#trackers].flatMap(([source, t]) =>
      t.state.kind === "current" ? [] : [{ source, change: t.state }],
    );
  }

  stateOf(source: string): GrammarChange {
    return this.#trackers.get(source)?.state ?? { kind: "current" };
  }

  /** Looks at every project's files now. */
  async check(): Promise<void> {
    await Promise.all([...this.#trackers.values()].map((t) => t.check()));
  }

  reload(source: string, reload: () => Promise<boolean>): Promise<ReloadAttempt> {
    const t = this.#trackers.get(source);
    return t ? t.reload(reload) : Promise.resolve("nothing-open");
  }
}

export interface ReloadCandidate {
  source: string;
  state: GrammarChange;
  reload(): Promise<ReloadAttempt>;
}

export interface ReloadReport {
  source: string;
  attempt: ReloadAttempt;
}

/**
 * The reload command over every open grammar project (#336): the ones noted as changed, or every one when none is
 * (the owner's rule: reload rebuilds everything). Each waits for its own files to settle and runs on its own, one
 * after the other: a project that fails or throws is reported and does not skip the rest.
 */
export async function reloadChanged(
  candidates: readonly ReloadCandidate[],
): Promise<ReloadReport[]> {
  const changed = candidates.filter((c) => c.state.kind !== "current");
  const reports: ReloadReport[] = [];
  for (const c of changed.length > 0 ? changed : candidates) {
    let attempt: ReloadAttempt;
    try {
      attempt = await c.reload();
    } catch {
      attempt = "failed";
    }
    reports.push({ source: c.source, attempt });
  }
  return reports;
}

const nameOf = (source: string) =>
  (source.split(/[\\/]/).pop() ?? source).replace(/\.fwdata$/i, "");

/** Plain words naming each project that was not reloaded and why; undefined when all were. */
export function reloadProblems(
  reports: readonly ReloadReport[],
  label: (source: string) => string = nameOf,
): string | undefined {
  const bad = reports.filter((r) => r.attempt !== "reloaded");
  if (bad.length === 0) return undefined;
  const why = (a: ReloadAttempt) =>
    a === "writing"
      ? "FieldWorks is still saving it, click again later"
      : "it could not be reloaded";
  return `Vern: not reloaded: ${bad.map((r) => `${label(r.source)} (${why(r.attempt)})`).join("; ")}.`;
}
