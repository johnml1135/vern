/**
 * Runs the latest request only: each `run` cancels the one before it, whether that is still
 * waiting out the delay (it never starts) or already started (its signal aborts). For work that
 * follows the user, such as a caret that moves faster than a read can finish.
 */
export class LatestOnly {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private current: AbortController | undefined;

  private readonly delayMs: number;

  constructor(delayMs: number) {
    this.delayMs = delayMs;
  }

  run(work: (signal: AbortSignal) => Promise<void>): void {
    this.cancel();
    const mine = new AbortController();
    this.current = mine;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void work(mine.signal).catch(() => {
        // The work reports its own failures; a throw here must not become an unhandled rejection.
      });
    }, this.delayMs);
  }

  /** Drops what is waiting and aborts what is running. */
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.current?.abort();
    this.current = undefined;
  }
}
