/**
 * The row traces of the finished search (#284), one pass at a time. The serve answers one request at a time, so a
 * pass still running when the next search starts would queue its traces ahead of that search's first parse:
 * `cancel` (called as a search starts) aborts the running pass and drops the passes waiting behind it.
 */
export class TraceQueue {
  #tail: Promise<unknown> = Promise.resolve();
  #abort = new AbortController();

  run(pass: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const { signal } = this.#abort;
    const next = this.#tail.then(async () => {
      if (signal.aborted) return;
      await pass(signal);
    });
    this.#tail = next.catch(() => undefined);
    return next;
  }

  cancel(): void {
    this.#abort.abort();
    this.#abort = new AbortController();
  }
}
