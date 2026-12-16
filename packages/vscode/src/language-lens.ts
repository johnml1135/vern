import {
  acceptedBreakdown,
  type BreakdownTally,
  isFontName,
  type LanguageBreakdown,
  type LanguageSources,
  type LensSpan,
  lensSpans,
} from "@vern/engine";
import type { Extraction } from "@vern/extract";
import { percent } from "./format.ts";
import { LatestOnly } from "./latest-only.ts";
import { inSlices, SLICE_ITEMS, type SliceClock } from "./slices.ts";
import type { AcceptedShare } from "./spell-controller.ts";
import {
  type DecorationSpec,
  decorationSpec,
  isBlank,
  type VernacularMarks,
} from "./vernacular-style.ts";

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
  /** With basis `accepted` or `assumed`: the words the check decided, so a status can say how many were not known (#230). */
  readonly words?: { readonly known: number; readonly unknown: number };
}

export interface LensDoc {
  readonly key: string;
  readonly version: number;
  /** True once the document has closed (a `TextDocument`'s `isClosed`): a pass for it stops. */
  readonly isClosed?: boolean;
}

export interface LensDeps<D extends LensDoc> {
  debounceMs(): number;
  /** A document the lens reads (a vern document with a project open). Others are cleared. */
  eligible(doc: D): boolean;
  /** The language of each span of `doc`; undefined when it cannot be read (no project, aborted). */
  spans(doc: D, signal: AbortSignal): Promise<readonly LensSpan[] | undefined>;
  /** A fresh tally the controller feeds the spans to a slice at a time. */
  tally(): BreakdownTally;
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
  readonly #accepted = new Map<string, AcceptedShare>();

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
    else if (share.complete) this.#accepted.set(doc.key, share);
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
    if (signal.aborted || doc.version !== version || doc.isClosed === true) return;
    if (!spans) {
      this.#states.delete(doc.key);
      this.#declared.delete(doc.key);
      this.#deps.clear(doc);
      return;
    }
    const tally = this.#deps.tally();
    // The sum over every span is made a slice at a time; a document edited, closed or re-run meanwhile gets nothing.
    const done = await inSlices(
      spans,
      (slice) => void tally.add(slice),
      () => signal.aborted || doc.version !== version || doc.isClosed === true,
    );
    if (!done) return;
    const declared: LensState = {
      version,
      spans,
      breakdown: tally.result(),
      basis: "declared",
    };
    this.#declared.set(doc.key, declared);
    this.#show(doc, declared);
  }

  #show(doc: D, declared: LensState): void {
    const share = this.#accepted.get(doc.key);
    let state = declared;
    if (share) {
      const breakdown = acceptedBreakdown(share.counts);
      const words = {
        known: share.counts.reduce((n, c) => n + c.words, 0),
        unknown: share.unknown ?? 0,
      };
      state = breakdown.primary
        ? { ...declared, breakdown, basis: "accepted", words }
        : {
            ...declared,
            basis: "assumed",
            words,
            ...(declared.breakdown.primary ? { assumed: declared.breakdown.primary } : {}),
          };
    }
    this.#states.set(doc.key, state);
    this.#deps.publish(doc, state);
  }
}

/**
 * `lensSpans` over every span of an extraction a slice at a time (a 5 MB Guide has 140,000, and one pass held the host
 * for over 100 ms, #442). The spans are the same as one pass gives; `undefined` when `stale` says the text, the document
 * or the run is gone, and then none of it is used.
 */
export async function lensSpansInSlices(
  extraction: Pick<Extraction, "spans">,
  sources: LanguageSources,
  stale: () => boolean,
  clock?: SliceClock,
  size?: number,
): Promise<LensSpan[] | undefined> {
  const out: LensSpan[] = [];
  const done = await inSlices(
    extraction.spans,
    (slice) => {
      for (const x of lensSpans({ spans: slice }, sources)) out.push(x);
    },
    stale,
    clock,
    size,
  );
  return done ? out : undefined;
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
  // The answer is the language's, not the span's: asked once for each language (#442).
  const vernacular = new Map<string, boolean>();
  const isVernacular = (l: string) => {
    let v = vernacular.get(l);
    if (v === undefined) {
      v = matches(l, vern) && !matches(l, analysis);
      vernacular.set(l, v);
    }
    return v;
  };
  return spans.filter((s) => isVernacular(s.language));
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

/** How one document's vernacular text looks: the merged marks and the writing-system fonts to look up, highest precedence first. */
export interface VernacularLook {
  marks: VernacularMarks;
  fonts: readonly Record<string, string>[];
}

/**
 * The font of a span's language: the `font` mark when it names a family or is `off`; else the writing system's own
 * font, from the first of `fonts` (the file's front matter, then the project config) that has one for the same
 * language and script. A name that is not a plain font name is never used.
 */
export function fontFor(look: VernacularLook, language: string): string | undefined {
  const { font } = look.marks;
  if (font === "off") return undefined;
  if (font !== "") return font;
  for (const source of look.fonts) {
    const key = Object.keys(source).find((k) => sameLanguageScript(k, language));
    const name = key === undefined ? undefined : source[key]?.trim();
    if (name && isFontName(name)) return name;
  }
  return undefined;
}

/** What one decoration look holds for a document. */
export interface PlannedLook {
  spec: DecorationSpec;
  spans: LensSpan[];
}

/**
 * Groups the vernacular spans (in `ranges` only, when given) by the look each draws with, a slice of spans at a time:
 * the marks are the same for all, the font differs per language. A look that draws nothing (colour `none`, no mark,
 * no font) is left out. A language has one look, so it is worked out once for the language and not once for each of
 * 140,000 spans (#442).
 */
class PlanBuilder {
  readonly plan = new Map<string, PlannedLook>();
  readonly #lookOfLanguage = new Map<string, { key: string; spec: DecorationSpec } | undefined>();
  readonly #look: VernacularLook;
  readonly #writingSystems: readonly WritingSystemKinds[];
  readonly #ranges: readonly (readonly [number, number])[] | undefined;

  constructor(
    look: VernacularLook,
    writingSystems: readonly WritingSystemKinds[],
    ranges?: readonly (readonly [number, number])[],
  ) {
    this.#look = look;
    this.#writingSystems = writingSystems;
    this.#ranges = ranges;
  }

  add(slice: readonly LensSpan[]): void {
    const vern = vernacularSpans(slice, this.#writingSystems);
    for (const span of this.#ranges ? spansInRanges(vern, this.#ranges) : vern) {
      let own = this.#lookOfLanguage.get(span.language);
      if (own === undefined && !this.#lookOfLanguage.has(span.language)) {
        const spec = decorationSpec(this.#look.marks, fontFor(this.#look, span.language));
        own = isBlank(spec) ? undefined : { key: JSON.stringify(spec), spec };
        this.#lookOfLanguage.set(span.language, own);
      }
      if (!own) continue;
      const held = this.plan.get(own.key);
      if (held) held.spans.push(span);
      else this.plan.set(own.key, { spec: own.spec, spans: [span] });
    }
  }
}

/**
 * The vernacular spans (in `ranges` only, when given) grouped by the look each draws with. Keyed by the look's
 * JSON, so the host makes one decoration type per look and a look nothing uses is gone from the plan.
 */
export function vernacularPlan(
  spans: readonly LensSpan[] | undefined,
  look: VernacularLook,
  writingSystems: readonly WritingSystemKinds[],
  ranges?: readonly (readonly [number, number])[],
): Map<string, PlannedLook> {
  const builder = new PlanBuilder(look, writingSystems, ranges);
  if (spans) builder.add(spans);
  return builder.plan;
}

export interface PainterDeps<D extends { version: number }, E extends object> {
  look(doc: D): VernacularLook;
  writingSystems(): readonly WritingSystemKinds[];
  /** The document's length in characters. */
  length(doc: D): number;
  /** What `editor` shows, with a margin, as offsets. */
  visible(doc: D, editor: E): readonly (readonly [number, number])[];
  /** Sets the decoration of one look (`key` is its JSON) on `editor`; an empty list clears it. */
  set(editor: E, key: string, spec: DecorationSpec, spans: readonly LensSpan[], doc: D): void;
  /** Whether the document has closed (a pass in slices stops there). */
  closed?(doc: D): boolean;
  /** Disposes the decoration types. */
  release(): void;
}

/**
 * The vernacular decoration without `vscode`. It draws from the spans the lens read, whatever the dotted-underline
 * lens setting; never from a state older than the document; and in a large document only what is visible, so a scroll
 * redraws a large document only. A look an editor showed and the new plan lacks is cleared, so a changed setting
 * leaves nothing of the old one.
 */
export class VernacularPainter<D extends { version: number }, E extends object> {
  readonly #deps: PainterDeps<D, E>;
  readonly #drawn = new WeakMap<E, Map<string, DecorationSpec>>();
  /** The newest paint of each editor: an older, slower one gives up when it finds itself passed. */
  readonly #tickets = new WeakMap<E, number>();
  #disposed = false;

  constructor(deps: PainterDeps<D, E>) {
    this.#deps = deps;
  }

  /**
   * Draws `state` (undefined clears). A state older than the document is left alone: edits move the old decorations,
   * the next state replaces them. Up to `SLICE_ITEMS` spans are planned here and now; more are planned in slices
   * (#442), and a newer paint of the same editor, an edit, a close or `dispose` stops an older one before it draws.
   */
  async paint(doc: D, editor: E, state: LensState | undefined): Promise<void> {
    if (this.#disposed || (state && state.version !== doc.version)) return;
    const ticket = (this.#tickets.get(editor) ?? 0) + 1;
    this.#tickets.set(editor, ticket);
    const ranges = this.#large(doc) ? this.#deps.visible(doc, editor) : undefined;
    const builder = new PlanBuilder(this.#deps.look(doc), this.#deps.writingSystems(), ranges);
    const spans = state?.spans;
    if (state && spans) {
      if (spans.length <= SLICE_ITEMS) builder.add(spans);
      else {
        const done = await inSlices(
          spans,
          (slice) => builder.add(slice),
          () =>
            this.#disposed ||
            this.#deps.closed?.(doc) === true ||
            doc.version !== state.version ||
            this.#tickets.get(editor) !== ticket,
        );
        if (!done) return;
      }
    }
    const plan = builder.plan;
    const before = this.#drawn.get(editor) ?? new Map<string, DecorationSpec>();
    for (const [key, spec] of before) {
      if (!plan.has(key)) this.#deps.set(editor, key, spec, [], doc);
    }
    const now = new Map<string, DecorationSpec>();
    for (const [key, p] of plan) {
      this.#deps.set(editor, key, p.spec, p.spans, doc);
      now.set(key, p.spec);
    }
    this.#drawn.set(editor, now);
  }

  /** The editor scrolled: only a large document has anything to redraw. */
  scrolled(doc: D, editor: E, state: LensState | undefined): void {
    if (state && this.#large(doc)) void this.paint(doc, editor, state);
  }

  dispose(): void {
    this.#disposed = true;
    this.#deps.release();
  }

  #large(doc: D): boolean {
    return this.#deps.length(doc) > LARGE_DOCUMENT_CHARS;
  }
}
