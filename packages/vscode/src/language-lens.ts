import type { LanguageBreakdown, LanguageShare, LensSpan } from "@vern/engine";
import { LatestOnly } from "./latest-only.ts";

/** A document's spans with their languages as of one version, and the breakdown they add up to. */
export interface LensState {
  readonly version: number;
  readonly spans: readonly LensSpan[];
  readonly breakdown: LanguageBreakdown;
}

export interface LensDoc {
  readonly key: string;
  readonly version: number;
}

export interface LensDeps<D extends LensDoc> {
  debounceMs(): number;
  /** A document the lens reads (a vern document with a project open). Others are cleared. */
  eligible(doc: D): boolean;
  /** The language of each span of `doc`; undefined when it cannot be read (no project, aborted). */
  spans(doc: D, signal: AbortSignal): Promise<readonly LensSpan[] | undefined>;
  breakdown(spans: readonly LensSpan[]): LanguageBreakdown;
  publish(doc: D, state: LensState): void;
  clear(doc: D): void;
}

/**
 * The language lens without `vscode`: one `LatestOnly` per document, so a burst of edits recomputes the
 * share once, after the pause (the same debounce spell checking uses). A result for a version the document
 * has moved past is dropped.
 */
export class LanguageLensController<D extends LensDoc> {
  readonly #deps: LensDeps<D>;
  readonly #runners = new Map<string, LatestOnly>();
  readonly #states = new Map<string, LensState>();

  constructor(deps: LensDeps<D>) {
    this.#deps = deps;
  }

  state(key: string): LensState | undefined {
    return this.#states.get(key);
  }

  schedule(doc: D, delayMs?: number): void {
    if (!this.#deps.eligible(doc)) {
      this.forget(doc.key);
      this.#deps.clear(doc);
      return;
    }
    const r = this.#runners.get(doc.key) ?? new LatestOnly(this.#deps.debounceMs());
    this.#runners.set(doc.key, r);
    r.run((signal) => this.#run(doc, signal), delayMs);
  }

  forget(key: string): void {
    this.#runners.get(key)?.cancel();
    this.#runners.delete(key);
    this.#states.delete(key);
  }

  /** The debounce setting changed: runners keep their delay, so drop them. */
  resetRunners(): void {
    for (const r of this.#runners.values()) r.cancel();
    this.#runners.clear();
  }

  dispose(): void {
    this.resetRunners();
  }

  async #run(doc: D, signal: AbortSignal): Promise<void> {
    const version = doc.version;
    const spans = await this.#deps.spans(doc, signal);
    if (signal.aborted || doc.version !== version) return;
    if (!spans) {
      this.#states.delete(doc.key);
      this.#deps.clear(doc);
      return;
    }
    const state = { version, spans, breakdown: this.#deps.breakdown(spans) };
    this.#states.set(doc.key, state);
    this.#deps.publish(doc, state);
  }
}

const percent = (s: LanguageShare) => `${s.share >= 0.995 ? 100 : Math.round(s.share * 100)}%`;

/** The status bar item: the primary language, or "multilingual"; undefined when there is no text. */
export function lensStatus(b: LanguageBreakdown): { text: string; tooltip: string } | undefined {
  if (!b.primary) return undefined;
  const lines = b.shares.map((s) => `${s.language} ${percent(s)}`);
  return {
    text: `$(globe) ${b.multilingual ? "multilingual" : b.primary}`,
    tooltip: `Language: ${lines.join(", ")}. Click for the breakdown.`,
  };
}

/** One quick pick row per language, primary first. */
export function lensPickItems(
  b: LanguageBreakdown,
): { label: string; description: string; detail: string }[] {
  return b.shares.map((s) => ({
    label: s.language,
    description: `${percent(s)}${s.language === b.primary ? " (primary)" : ""}`,
    detail: `${s.spans} ${s.spans === 1 ? "span" : "spans"}, ${s.chars} characters`,
  }));
}
