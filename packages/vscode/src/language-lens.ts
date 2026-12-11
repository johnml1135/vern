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

/** `vern.vernacular.style`: how vernacular text is marked out of the box. */
export type VernacularStyle = "color" | "bold" | "colorBold" | "off";

export const VERNACULAR_STYLES: readonly VernacularStyle[] = ["color", "bold", "colorBold", "off"];

/** An unknown or missing value is the default, `color`. */
export function vernacularStyleOf(value: unknown): VernacularStyle {
  return VERNACULAR_STYLES.includes(value as VernacularStyle)
    ? (value as VernacularStyle)
    : "color";
}

/** The project's writing systems as the host knows them (the project index's `ws()`): `kind` tells vernacular from analysis. */
export interface WritingSystemKinds {
  readonly id: string;
  readonly kind: string;
}

/** A tag's language and script, the script filled in by likely subtags (`ta` is `ta`+`Taml`); undefined for a tag Intl rejects. */
function languageScript(tag: string): string | undefined {
  try {
    const l = new Intl.Locale(tag).maximize();
    return `${l.language}-${l.script ?? ""}`;
  } catch {
    return undefined;
  }
}

/** Two tags name the same language in the same script: `ta` and `ta-Taml` do, `ta` and `ta-Latn` do not. Unparseable tags match only exactly, ignoring case. */
export function sameLanguageScript(a: string, b: string): boolean {
  if (a.toLowerCase() === b.toLowerCase()) return true;
  const x = languageScript(a);
  return x !== undefined && x === languageScript(b);
}

/**
 * The spans in a vernacular language: the span's language is one of the project's vernacular writing systems
 * (`kind` "vern"; same language and script, see `sameLanguageScript`) and not also one of its analysis writing systems.
 * A span with nothing declared is "(assumed) primary", the project's default vernacular, so it counts as vernacular
 * only through the same test; the analysis language and text in other languages never do. No project, no spans.
 */
export function vernacularSpans(
  spans: readonly LensSpan[],
  writingSystems: readonly WritingSystemKinds[],
): LensSpan[] {
  const ids = (kind: string) => writingSystems.filter((w) => w.kind === kind).map((w) => w.id);
  const vern = ids("vern");
  if (vern.length === 0) return [];
  const analysis = ids("analysis");
  const matches = (l: string, of: readonly string[]) => of.some((id) => sameLanguageScript(l, id));
  return spans.filter((s) => matches(s.language, vern) && !matches(s.language, analysis));
}

/** A document longer than this (characters) is decorated in the visible range only (the spell check's approach, #216). */
export const LARGE_DOCUMENT_CHARS = 200_000;

/** The spans that overlap any of `ranges` (`[start, end)` offsets). */
export function spansInRanges(
  spans: readonly LensSpan[],
  ranges: readonly (readonly [number, number])[],
): LensSpan[] {
  return spans.filter((s) => ranges.some(([a, b]) => s.start < b && s.end > a));
}

/**
 * What each vernacular decoration type holds for one document: the vernacular spans (in `ranges` only, when given)
 * under the type of `style`, and nothing under the other types, so a setting change clears the old style and `off`
 * clears all. The spans are those the lens already read.
 */
export function vernacularPlan(
  spans: readonly LensSpan[] | undefined,
  style: VernacularStyle,
  writingSystems: readonly WritingSystemKinds[],
  ranges?: readonly (readonly [number, number])[],
): Record<Exclude<VernacularStyle, "off">, LensSpan[]> {
  const plan: Record<Exclude<VernacularStyle, "off">, LensSpan[]> = {
    color: [],
    bold: [],
    colorBold: [],
  };
  if (!spans || style === "off") return plan;
  const vern = vernacularSpans(spans, writingSystems);
  plan[style] = ranges ? spansInRanges(vern, ranges) : vern;
  return plan;
}

export type VernacularType = Exclude<VernacularStyle, "off">;
const VERNACULAR_TYPES: readonly VernacularType[] = ["color", "bold", "colorBold"];

export interface PainterDeps<D extends { version: number }, E> {
  style(): VernacularStyle;
  writingSystems(): readonly WritingSystemKinds[];
  /** The document's length in characters. */
  length(doc: D): number;
  /** What `editor` shows, with a margin, as offsets. */
  visible(doc: D, editor: E): readonly (readonly [number, number])[];
  /** Sets the decoration of one type on `editor`; an empty list clears it. */
  set(editor: E, type: VernacularType, spans: readonly LensSpan[], doc: D): void;
  /** Disposes the decoration types. */
  release(): void;
}

/**
 * The vernacular decoration without `vscode`. It draws from the spans the lens read, whatever the dotted-underline
 * lens setting; never from a state older than the document; and in a large document only what is visible, so a scroll
 * redraws a large document only.
 */
export class VernacularPainter<D extends { version: number }, E> {
  readonly #deps: PainterDeps<D, E>;
  #disposed = false;

  constructor(deps: PainterDeps<D, E>) {
    this.#deps = deps;
  }

  /** Draws `state` (undefined clears). A state older than the document is left alone: edits move the old decorations, the next state replaces them. */
  paint(doc: D, editor: E, state: LensState | undefined): void {
    if (this.#disposed || (state && state.version !== doc.version)) return;
    const ranges = this.#large(doc) ? this.#deps.visible(doc, editor) : undefined;
    const plan = vernacularPlan(
      state?.spans,
      this.#deps.style(),
      this.#deps.writingSystems(),
      ranges,
    );
    for (const t of VERNACULAR_TYPES) this.#deps.set(editor, t, plan[t], doc);
  }

  /** The editor scrolled: only a large document has anything to redraw. */
  scrolled(doc: D, editor: E, state: LensState | undefined): void {
    if (state && this.#large(doc)) this.paint(doc, editor, state);
  }

  dispose(): void {
    this.#disposed = true;
    this.#deps.release();
  }

  #large(doc: D): boolean {
    return this.#deps.length(doc) > LARGE_DOCUMENT_CHARS;
  }
}
