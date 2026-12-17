/**
 * Runs a block-reading generator (`scanBlocks`, `readBlocks`) in time slices: it goes on until `sliceMs` of the host's
 * time are used, then gives the host a turn (`yieldTurn`) and goes on. A key typed during a slice waits for that slice
 * only, which is why the default is short (4.5 ms: design.md, round 2 B).
 *
 * Resolves with the generator's result, or `undefined` as soon as `signal` aborts (the generator is closed, so it holds
 * nothing). Every step of the generator is one that is small enough to stop at.
 */
export interface DriveOptions {
  /** Time one slice may take before the host gets a turn. Default 4.5 ms. */
  readonly sliceMs?: number;
  /** The clock, in milliseconds; a test passes its own. Default `performance.now`. */
  readonly now?: () => number;
  /** Gives the host a turn. Default: a timer of 0 ms, which lets input and I/O in. */
  readonly yieldTurn?: () => Promise<void>;
  readonly signal?: AbortSignal | undefined;
}

export const DEFAULT_SLICE_MS = 4.5;

export async function drive<T>(
  steps: Generator<void, T | undefined>,
  options: DriveOptions = {},
): Promise<T | undefined> {
  const sliceMs = options.sliceMs ?? DEFAULT_SLICE_MS;
  const now = options.now ?? (() => performance.now());
  const yieldTurn = options.yieldTurn ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
  const { signal } = options;
  let sliceStart = now();
  for (;;) {
    if (signal?.aborted) {
      steps.return(undefined);
      return undefined;
    }
    const step = steps.next();
    if (step.done) {
      // An abort that came while the last step ran: the answer is for a text that has changed.
      if (signal?.aborted) return undefined;
      return step.value;
    }
    if (now() - sliceStart >= sliceMs) {
      await yieldTurn();
      sliceStart = now();
    }
  }
}
