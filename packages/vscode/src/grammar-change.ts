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
