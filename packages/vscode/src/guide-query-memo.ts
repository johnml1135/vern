/**
 * The last query results of each shown Guide working copy, for the "Run query" lenses (#14): kept per document
 * and used only for the same revision. No `vscode` in it.
 */
export class GuideQueryMemo<T> {
  readonly #by = new Map<string, { version: number; results: T }>();

  set(key: string, version: number, results: T): void {
    this.#by.set(key, { version, results });
  }

  get(key: string): { version: number; results: T } | undefined {
    return this.#by.get(key);
  }

  delete(key: string): void {
    this.#by.delete(key);
  }

  clear(): void {
    this.#by.clear();
  }

  get size(): number {
    return this.#by.size;
  }
}

/** Forgets every result when the open project or its grammar changes: a count made under the old grammar must not show. */
export function clearOnProjectChange(
  memo: { clear(): void },
  onProjectChanged: (listener: () => void) => { dispose(): void },
): { dispose(): void } {
  return onProjectChanged(() => memo.clear());
}
