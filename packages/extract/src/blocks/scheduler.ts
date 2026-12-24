import { DEFAULT_SLICE_MS } from "./drive.ts";

/** Priority lane for the shared extension-host slice scheduler (ADR 0005 §1). */
export type SlicePriority = "interactive" | "background";

export interface SliceSchedulerOptions {
  /** Time one slice may take before yielding to the host. Default `DEFAULT_SLICE_MS` (4.5 ms). */
  readonly sliceMs?: number;
  /** Clock in milliseconds; tests inject their own. Default `performance.now`. */
  readonly now?: () => number;
  /** Gives the host a turn. Default: `setTimeout(r, 0)`, which lets input and I/O in. */
  readonly yieldTurn?: () => Promise<void>;
}

export interface SliceTaskOptions {
  /** Default `"interactive"`. Interactive work always preempts background work. */
  readonly priority?: SlicePriority | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface SliceTask<T> {
  readonly promise: Promise<T | undefined>;
  /** Promotes a queued or running task to `priority` (upgrades only: `"background"` -> `"interactive"`). */
  promote(priority: SlicePriority): void;
}

type GenEntry = {
  readonly kind: "gen";
  readonly steps: Generator<void, unknown>;
  priority: SlicePriority;
  readonly signal: AbortSignal | undefined;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  cleanup: () => void;
  settled: boolean;
};

type TurnEntry = {
  readonly kind: "turn";
  priority: SlicePriority;
  readonly signal: AbortSignal | undefined;
  readonly resolve: (admitted: boolean) => void;
  cleanup: () => void;
  settled: boolean;
};

type QueueEntry = GenEntry | TurnEntry;

function removeEntry(queue: QueueEntry[], entry: QueueEntry): void {
  const i = queue.indexOf(entry);
  if (i >= 0) queue.splice(i, 1);
}

/**
 * One shared 4–5 ms cooperative time-slice scheduler for block scanning, block reading, spell checking,
 * language lens, and hover (ADR 0005 §1). Every step checks the `interactive` lane before `background`,
 * so caret/visible/hover work preempts offscreen scanning immediately.
 */
export class SliceScheduler {
  readonly sliceMs: number;
  readonly #now: () => number;
  readonly #yieldTurn: () => Promise<void>;
  readonly #interactive: QueueEntry[] = [];
  readonly #background: QueueEntry[] = [];
  #activeEntry: QueueEntry | undefined;
  #scheduled = false;
  #running = false;
  #disposed = false;

  constructor(options: SliceSchedulerOptions = {}) {
    this.sliceMs = options.sliceMs ?? DEFAULT_SLICE_MS;
    this.#now = options.now ?? (() => performance.now());
    this.#yieldTurn = options.yieldTurn ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
  }

  get pending(): number {
    return this.#interactive.length + this.#background.length;
  }

  hasPending(priority: SlicePriority): boolean {
    return priority === "interactive" ? this.#interactive.length > 0 : this.#background.length > 0;
  }

  /**
   * Drives a block-reading generator in the shared slice budget at `priority` (default `"interactive"`).
   * Resolves with the generator's return value, or `undefined` when `signal` aborts or the scheduler is disposed.
   */
  run<T>(
    steps: Generator<void, T | undefined>,
    options: SliceTaskOptions = {},
  ): Promise<T | undefined> {
    return this.schedule(steps, options).promise;
  }

  /**
   * Same as `run()`, returning a handle whose `promote("interactive")` upgrades an in-flight background
   * task into the interactive queue without waiting for the current background backlog.
   */
  schedule<T>(steps: Generator<void, T | undefined>, options: SliceTaskOptions = {}): SliceTask<T> {
    const priority = options.priority ?? "interactive";
    const signal = options.signal;
    if (this.#disposed || signal?.aborted) {
      try {
        steps.return(undefined);
      } catch {
        // Closing a caller-supplied generator must not throw during scheduling.
      }
      return { promise: Promise.resolve(undefined), promote: () => {} };
    }
    let entryRef!: GenEntry;
    const promise = new Promise<T | undefined>((resolve, reject) => {
      const queue = this.#queueFor(priority);
      const entry: GenEntry = {
        kind: "gen",
        steps: steps as Generator<void, unknown>,
        priority,
        signal,
        resolve: resolve as (value: unknown) => void,
        reject,
        cleanup: () => {},
        settled: false,
      };
      entryRef = entry;
      this.#attachAbort(entry);
      queue.push(entry);
      this.#schedulePump();
    });
    return {
      promise,
      promote: (next: SlicePriority) => this.#promoteEntry(entryRef, next),
    };
  }

  /**
   * Yields to the host event loop and waits for a scheduler turn at `priority` (default `"background"`).
   * Background callers resume only once no `interactive` work is pending. Resolves `false` if aborted or disposed.
   */
  nextTurn(priority: SlicePriority = "background", signal?: AbortSignal): Promise<boolean> {
    if (this.#disposed || signal?.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const queue = this.#queueFor(priority);
      const entry: TurnEntry = {
        kind: "turn",
        priority,
        signal,
        resolve,
        cleanup: () => {},
        settled: false,
      };
      this.#attachAbort(entry);
      queue.push(entry);
      this.#schedulePump();
    });
  }

  /** Cancels all queued tasks and waiters cleanly. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const queue of [this.#interactive, this.#background]) {
      while (queue.length > 0) {
        const entry = queue.shift() as QueueEntry;
        if (!entry.settled && entry !== this.#activeEntry) this.#cancelEntry(entry);
      }
    }
  }

  #queueFor(priority: SlicePriority): QueueEntry[] {
    return priority === "interactive" ? this.#interactive : this.#background;
  }

  #promoteEntry(entry: QueueEntry, next: SlicePriority): void {
    if (this.#disposed || entry.settled || next !== "interactive" || entry.priority === next)
      return;
    const from = this.#background;
    const idx = from.indexOf(entry);
    if (idx < 0) return;
    from.splice(idx, 1);
    entry.priority = "interactive";
    this.#interactive.push(entry);
    this.#schedulePump();
  }

  #attachAbort(entry: QueueEntry): void {
    const signal = entry.signal;
    if (!signal) return;
    const onAbort = () => {
      // Never call steps.return() synchronously while steps.next() is on the stack (throws "Generator is already running").
      if (entry === this.#activeEntry) return;
      removeEntry(this.#queueFor(entry.priority), entry);
      if (!entry.settled) this.#cancelEntry(entry);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    entry.cleanup = () => signal.removeEventListener("abort", onAbort);
  }

  #settleEntry(entry: QueueEntry, fn: () => void): void {
    entry.settled = true;
    entry.cleanup();
    fn();
  }

  #cancelEntry(entry: QueueEntry): void {
    this.#settleEntry(entry, () => {
      if (entry.kind === "gen") {
        try {
          entry.steps.return(undefined);
        } catch {
          // A finally-block throw during abort must not escape AbortController.abort().
        } finally {
          entry.resolve(undefined);
        }
      } else {
        entry.resolve(false);
      }
    });
  }

  #schedulePump(): void {
    if (this.#running || this.#scheduled || this.#disposed) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (!this.#running && !this.#disposed && this.pending > 0) {
        void this.#pump();
      }
    });
  }

  async #pump(): Promise<void> {
    this.#running = true;
    try {
      while (!this.#disposed && this.pending > 0) {
        let sliceStart = this.#now();
        let ranAny = false;
        let alreadyYielded = false;
        while (!this.#disposed && this.pending > 0) {
          if (ranAny && this.#now() - sliceStart >= this.sliceMs) break;
          const queue = this.#interactive.length > 0 ? this.#interactive : this.#background;
          const entry = queue[0] as QueueEntry;
          if (entry.settled || entry.signal?.aborted) {
            removeEntry(queue, entry);
            if (!entry.settled) this.#cancelEntry(entry);
            continue;
          }
          if (entry.kind === "turn") {
            // Yield to the host first so input/I/O can run and arriving interactive work can preempt.
            await this.#yieldTurn();
            // Reset the slice clock after yielding so arriving work gets a full fresh slice budget.
            sliceStart = this.#now();
            alreadyYielded = true;
            if (this.#disposed) break;
            if (entry.settled || entry.signal?.aborted) {
              removeEntry(this.#queueFor(entry.priority), entry);
              if (!entry.settled) this.#cancelEntry(entry);
              continue;
            }
            if (entry.priority === "background" && this.#interactive.length > 0) {
              continue;
            }
            removeEntry(this.#queueFor(entry.priority), entry);
            this.#settleEntry(entry, () => entry.resolve(true));
            // Yield before pumping any remaining queued task so the admitted caller runs in its own slice turn.
            if (this.pending > 0) {
              await this.#yieldTurn();
            }
            break;
          }
          ranAny = true;
          let step: IteratorResult<void, unknown>;
          try {
            this.#activeEntry = entry;
            step = entry.steps.next();
          } catch (err) {
            removeEntry(this.#queueFor(entry.priority), entry);
            this.#settleEntry(entry, () => entry.reject(err));
            continue;
          } finally {
            this.#activeEntry = undefined;
          }
          if (step.done) {
            removeEntry(this.#queueFor(entry.priority), entry);
            const aborted = entry.signal?.aborted === true;
            this.#settleEntry(entry, () => entry.resolve(aborted ? undefined : step.value));
          } else if (entry.signal?.aborted || this.#disposed) {
            removeEntry(this.#queueFor(entry.priority), entry);
            this.#cancelEntry(entry);
          }
        }
        if (this.#disposed) break;
        if (this.pending > 0 && !alreadyYielded) {
          // Rotate background tasks across slices so long tasks share the lane fairly.
          if (this.#interactive.length === 0 && this.#background.length > 1) {
            const first = this.#background.shift() as QueueEntry;
            this.#background.push(first);
          }
          await this.#yieldTurn();
        }
      }
    } finally {
      this.#running = false;
      if (!this.#disposed && this.pending > 0) {
        this.#schedulePump();
      }
    }
  }
}
