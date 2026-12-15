/**
 * The last result per key for one document version, so the diagnostics, the Problems panel, the lenses and the
 * outline of an unchanged document share one parse (#264). One entry per key, so it is bounded by the open documents.
 */
export class VersionCache<T> {
  readonly #entries = new Map<string, { version: number; value: T }>();

  get(key: string, version: number, make: () => T): T {
    const hit = this.#entries.get(key);
    if (hit && hit.version === version) return hit.value;
    const value = make();
    this.#entries.set(key, { version, value });
    return value;
  }

  forget(key: string): void {
    this.#entries.delete(key);
  }

  clear(): void {
    this.#entries.clear();
  }
}
