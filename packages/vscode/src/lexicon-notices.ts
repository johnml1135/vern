/**
 * PanGloss's refusals of a resent lexicon, per project (a grammar-fingerprint mismatch: the roots file was made
 * for another grammar). Kept so the Root finder and the status bar can show them; a log line alone is not seen.
 * No `vscode` in it.
 */
export class LexiconNotices {
  readonly #by = new Map<string, string>();
  readonly #listeners = new Set<() => void>();

  /** A refusal message, or undefined when the roots were taken (clears the notice). */
  set(project: string, refusal: string | undefined): void {
    if (refusal === undefined ? !this.#by.delete(project) : this.#by.get(project) === refusal)
      return;
    if (refusal !== undefined) this.#by.set(project, refusal);
    for (const l of this.#listeners) l();
  }

  get(project: string): string | undefined {
    return this.#by.get(project);
  }

  list(): { project: string; message: string }[] {
    return [...this.#by].map(([project, message]) => ({ project, message }));
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
