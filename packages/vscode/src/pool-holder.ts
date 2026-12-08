/** Owns the one live pool and its router; a reset while a build is in flight cannot leak the stale pool. */
export class PoolHolder<P extends { dispose(): Promise<void> | void }, R> {
  #pool: P | undefined;
  #starting: Promise<R | undefined> | undefined;
  #generation = 0;
  readonly #build: () => Promise<{ pool: P; router: R } | undefined>;

  constructor(build: () => Promise<{ pool: P; router: R } | undefined>) {
    this.#build = build;
  }

  current(): P | undefined {
    return this.#pool;
  }

  /** The router, building the pool on first use; undefined when the build failed (the next call retries). */
  get(): Promise<R | undefined> {
    if (this.#starting) return this.#starting;
    const gen = this.#generation;
    const starting = this.#start(gen);
    this.#starting = starting;
    return starting;
  }

  async #start(gen: number): Promise<R | undefined> {
    const built = await this.#build();
    if (gen !== this.#generation) {
      // Settings changed while this was building: it was made for the old settings, so drop it.
      await built?.pool.dispose();
      return this.get();
    }
    if (!built) {
      this.#starting = undefined;
      return undefined;
    }
    this.#pool = built.pool;
    return built.router;
  }

  /** Drops the current pool (and any build in flight); the next `get` builds afresh. */
  async reset(): Promise<void> {
    const old = this.#pool;
    this.#pool = undefined;
    this.#starting = undefined;
    this.#generation++;
    await old?.dispose();
  }
}
