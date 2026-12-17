/** Owns the one live pool and its router; a reset while a build is in flight cannot leak the stale pool. */
export class PoolHolder<P extends { dispose(): Promise<void> | void }, R> {
  #pool: P | undefined;
  #router: R | undefined;
  #starting: Promise<R | undefined> | undefined;
  #generation = 0;
  #closed = false;
  #down = false;
  readonly #build: () => Promise<{ pool: P; router: R } | undefined>;

  constructor(build: () => Promise<{ pool: P; router: R } | undefined>) {
    this.#build = build;
  }

  current(): P | undefined {
    return this.#pool;
  }

  /** The router built with the current pool. */
  currentRouter(): R | undefined {
    return this.#router;
  }

  /** A build is in flight and has not yet produced a router. */
  building(): boolean {
    return this.#starting !== undefined && this.#router === undefined;
  }

  /** The router, building the pool on first use; undefined when the build failed or the holder is closed (the next call retries unless closed). */
  get(): Promise<R | undefined> {
    if (this.#closed || this.#down) return Promise.resolve(undefined);
    if (this.#starting) return this.#starting;
    const starting = this.#start(this.#generation);
    this.#starting = starting;
    return starting;
  }

  async #start(gen: number): Promise<R | undefined> {
    let built: { pool: P; router: R } | undefined;
    try {
      built = await this.#build();
    } catch (err) {
      if (gen === this.#generation) this.#starting = undefined; // let the next call retry
      throw err;
    }
    if (gen !== this.#generation || this.#closed || this.#down) {
      // Settings changed (or the extension shut down) while this was building: drop it.
      try {
        await built?.pool.dispose();
      } catch {
        // a stale pool that fails to stop must not fail the caller who wants a fresh one
      }
      return this.get();
    }
    if (!built) {
      this.#starting = undefined;
      return undefined;
    }
    this.#pool = built.pool;
    this.#router = built.router;
    return built.router;
  }

  /** Drops the current pool (and any build in flight); the next `get` builds afresh. */
  async reset(): Promise<void> {
    const old = this.#pool;
    this.#pool = undefined;
    this.#router = undefined;
    this.#starting = undefined;
    this.#generation++;
    await old?.dispose();
  }

  /** No project is chosen (#494): drops the pool and every build in flight, and `get` builds nothing until `resume`. A start that finishes later is disposed, never installed. */
  async stop(): Promise<void> {
    this.#down = true;
    await this.reset();
  }

  /** A project is chosen again: `get` builds on demand as before. */
  resume(): void {
    this.#down = false;
  }

  /** Whether `stop` is in force. */
  get stopped(): boolean {
    return this.#down;
  }

  /** Terminal: drops the pool and every build in flight, and `get` never builds again. */
  async dispose(): Promise<void> {
    this.#closed = true;
    await this.reset();
  }
}
