import {
  type AcceptedCount,
  acceptedBreakdown,
  type LanguageBreakdown,
  type LensSpan,
} from "@vern/engine";
import { percent } from "./format.ts";
import { LatestOnly } from "./latest-only.ts";
import type { AcceptedShare } from "./spell-controller.ts";

/**
 * What the breakdown of a document is made of (O30): `declared` is each span's declared language by word
 * characters, shown until the spell check has answered; `accepted` is the share of the words PanGloss accepted,
 * per deciding language; `assumed` is a check that accepted nothing, so the document's declared primary language is assumed (O25).
 */
export type LensBasis = "declared" | "accepted" | "assumed";

/** A document's spans with their languages as of one version, and the breakdown they add up to. */
export interface LensState {
  readonly version: number;
  readonly spans: readonly LensSpan[];
  readonly breakdown: LanguageBreakdown;
  readonly basis: LensBasis;
  /** With basis `assumed`: the declared primary language of the document. */
  readonly assumed?: string;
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
  /** The declared state of each document, before the accepted share replaces its breakdown. */
  readonly #declared = new Map<string, LensState>();
  /** The last complete accepted share of each document: a partial run never replaces it. */
  readonly #accepted = new Map<string, readonly AcceptedCount[]>();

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
    this.#declared.delete(key);
    this.#accepted.delete(key);
  }

  /**
   * The accepted words of the spell check's latest finished run (O30), or `undefined` to withdraw them. It is a
   * subscription to results that the spell controller already debounces, so nothing here schedules a check.
   * Held until the spans are read; the lens then shows the share of accepted words.
   */
  setAccepted(doc: D, share: AcceptedShare | undefined): void {
    if (!share) this.#accepted.delete(doc.key);
    else if (share.complete) this.#accepted.set(doc.key, share.counts);
    // A partial run (checked ranges only) keeps the last complete share, or the declared one if none.
    const declared = this.#declared.get(doc.key);
    if (declared) this.#show(doc, declared);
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
      this.#declared.delete(doc.key);
      this.#deps.clear(doc);
      return;
    }
    const declared: LensState = {
      version,
      spans,
      breakdown: this.#deps.breakdown(spans),
      basis: "declared",
    };
    this.#declared.set(doc.key, declared);
    this.#show(doc, declared);
  }

  #show(doc: D, declared: LensState): void {
    const counts = this.#accepted.get(doc.key);
    let state = declared;
    if (counts) {
      const breakdown = acceptedBreakdown(counts);
      state = breakdown.primary
        ? { ...declared, breakdown, basis: "accepted" }
        : {
            ...declared,
            basis: "assumed",
            ...(declared.breakdown.primary ? { assumed: declared.breakdown.primary } : {}),
          };
    }
    this.#states.set(doc.key, state);
    this.#deps.publish(doc, state);
  }
}

/** One quick pick row per language, primary first. */
export function lensPickItems(
  b: LanguageBreakdown,
  basis: LensBasis = "declared",
): { label: string; description: string; detail: string }[] {
  const unit = basis === "accepted" ? "word" : "span";
  return b.shares.map((s) => ({
    label: s.language,
    description: `${percent(s)}${s.language === b.primary ? " (primary)" : ""}`,
    detail: `${s.spans} ${unit}${s.spans === 1 ? "" : "s"}, ${s.chars} characters`,
  }));
}
