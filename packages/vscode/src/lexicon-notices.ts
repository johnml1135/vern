import { type RefusalLocation, refusalLocation } from "./refusal-location.ts";

interface LexiconNoticeEntry {
  message: string;
  line?: number | undefined;
  column?: number | undefined;
}

/**
 * PanGloss's refusals of a resent lexicon, per project (a grammar-fingerprint mismatch: the roots file was made
 * for another grammar). Kept so the Root finder and the status bar can show them; a log line alone is not seen.
 * No `vscode` in it.
 */
export class LexiconNotices {
  readonly #by = new Map<string, LexiconNoticeEntry>();
  readonly #listeners = new Set<() => void>();
  readonly #clearing = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #clearMs: number;

  constructor(clearMs = 1000) {
    this.#clearMs = clearMs;
  }

  /**
   * A refusal message (with optional structured `location` from PanGloss `#1586`), or undefined when the roots were
   * taken (clears the notice). The clear waits a moment: a serve that shuts down and is sent the roots again reports
   * undefined and then the same refusal, which must not show as two renders.
   */
  set(project: string, refusal: string | undefined, location?: RefusalLocation): void {
    const pending = this.#clearing.get(project);
    if (pending !== undefined) {
      clearTimeout(pending);
      this.#clearing.delete(project);
    }
    if (refusal === undefined) {
      if (!this.#by.has(project)) return;
      this.#clearing.set(
        project,
        setTimeout(() => {
          this.#clearing.delete(project);
          if (this.#by.delete(project)) for (const l of this.#listeners) l();
        }, this.#clearMs),
      );
      return;
    }
    const loc = refusalLocation(location);
    const prev = this.#by.get(project);
    if (prev && prev.message === refusal && prev.line === loc?.line && prev.column === loc?.column)
      return;
    this.#by.set(project, {
      message: refusal,
      ...(loc
        ? { line: loc.line, ...(loc.column !== undefined ? { column: loc.column } : {}) }
        : {}),
    });
    for (const l of this.#listeners) l();
  }

  /** Forgets everything said about a project that is gone (a reload made a new copy). */
  forget(project: string): void {
    const pending = this.#clearing.get(project);
    if (pending !== undefined) clearTimeout(pending);
    this.#clearing.delete(project);
    if (this.#by.delete(project)) for (const l of this.#listeners) l();
  }

  /** Drops pending clears so no timer outlives the extension. */
  dispose(): void {
    for (const t of this.#clearing.values()) clearTimeout(t);
    this.#clearing.clear();
    this.#listeners.clear();
  }

  get(project: string): string | undefined {
    return this.#by.get(project)?.message;
  }

  list(): {
    project: string;
    message: string;
    line?: number | undefined;
    column?: number | undefined;
  }[] {
    return [...this.#by].map(([project, entry]) => ({
      project,
      message: entry.message,
      ...(entry.line !== undefined ? { line: entry.line } : {}),
      ...(entry.column !== undefined ? { column: entry.column } : {}),
    }));
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
