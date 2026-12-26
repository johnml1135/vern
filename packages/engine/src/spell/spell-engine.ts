import type { CasePolicy } from "../config/types.ts";
import { callCheckStamped, type PanGlossEngine, supportsOp } from "../engine.ts";
import type { ClassSignature } from "../roots/types.ts";
import type {
  CheckOptions,
  CheckReply,
  CheckVerdict,
  ClassifyResult,
  CostTable,
  EngineError,
  EngineState,
  RequestLane,
  Result,
  StemChoice,
  StemClassEntry,
  StemPreview,
  SuggestOutcome,
} from "../types.ts";
import { DICTIONARIES_CAPABILITY } from "./dictionaries.ts";

/**
 * What asking for the grammar's stem classes came to. `unavailable`: the loaded PanGloss's `--describe` does not say
 * `inventory` answers `stemClasses`. `cannotAdd`: it does, and the answer has no
 * `stemClasses`: the grammar cannot hold added stems, which is not an empty list. `stopped`: a deadline, a cancel or
 * a work limit ended it before every class was listed.
 */
export type StemClassLookup =
  | { kind: "unavailable" }
  | { kind: "cannotAdd" }
  | { kind: "stopped" }
  | { kind: "ok"; classes: StemClassEntry[] }
  | { kind: "error"; error: EngineError };

/** What asking for corrections came to. `unavailable`: the loaded PanGloss has no `suggest` op. */
export type SuggestLookup =
  | { kind: "unavailable" }
  /** The ask was cancelled (a keystroke, a closed document): nothing is offered, nothing is logged. */
  | { kind: "stopped" }
  | {
      kind: "ok";
      outcome: SuggestOutcome;
      slow: boolean;
      preparing?: true;
      /** A first answer: PanGloss is still looking and a final answer follows (#447). Never cached. */
      stillLooking?: true;
    }
  | { kind: "error"; error: EngineError };

/**
 * What asking for Added-stem choices came to. `unavailable`: the loaded PanGloss has no `stems` op (quiet: no
 * menu entries). `stopped`: the deadline or a cancel ended it, so nothing is offered and nothing is kept.
 */
export type StemLookup =
  | { kind: "unavailable" }
  | { kind: "stopped" }
  | { kind: "ok"; choices: StemChoice[] }
  | { kind: "error"; error: EngineError };

/**
 * What PanGloss reported about the screen, as two labels. `preparing`: `screen: "building"`, the only status that
 * means a later ask may find it built (PanGloss starts the build itself and owns that decision, #1327). `slow`: any
 * other reason the screen did not back the search, or the edit cap PanGloss applied was 1.
 */
const labelsOf = (o: SuggestOutcome): { slow: boolean; preparing?: true } =>
  o.screen === "building"
    ? { slow: false, preparing: true }
    : { slow: (o.screen !== undefined && o.screen !== "used") || o.maxEditsApplied === 1 };

/** Added-stem choices the menu offers. */
export const STEM_CHOICES = 3;

/** serve takes at most this many checks in one `check` request. */
export const MAX_CHECKS = 65_536;
/**
 * Default checks per request. serve is one FIFO per project, so a large batch holds up hover and cursor
 * follow behind it; a small one lets them in between.
 */
export const DEFAULT_BATCH = 100;
/** Words per `check` in the background lane. */
export const BACKGROUND_BATCH = 25;

export interface SpellEngineOptions {
  /** Words per `check` request, clamped to 1..65,536; default 100. */
  batchSize?: number;
  /** Suggestions asked per word; default 10. */
  maxSuggestions?: number;
  /** Default `written-then-lower`; sent with every `check`. */
  casePolicy?: CasePolicy;
  /**
   * The keyboard cost table for a language (the first of the request's languages), or undefined for none (PanGloss
   * maps no keyboard to it, or this one cannot build tables). It may be asked of PanGloss (`keyboardCostTable`), so it
   * may answer later; `suggestions` waits for it, and sends it to `suggest` unchanged.
   */
  costTable?: (
    language: string | undefined,
  ) => CostTable | undefined | Promise<CostTable | undefined>;
  /** Called when `suggest` returns `bad_request` / `document_unknown`, before retrying once without `documentId`. */
  onDocumentUnknown?: (documentId: string) => void;
}

/** One `classify` answer: each distinct word's result and the consistent `inputsStamp` across batches. */
export interface StampedClassification {
  readonly results: Map<string, ClassifyResult>;
  /** As `StampedVerdicts.inputsStamp`. */
  readonly inputsStamp?: string | undefined;
}

/** One `verdictsStamped` answer: the verdicts keyed by word and the consistent `inputsStamp` across batches. */
export interface StampedVerdicts {
  readonly verdicts: Map<string, CheckVerdict>;
  /** 64-hex hash of the PanGloss inputs that answered every batch; absent on older binaries, empty input, or mixed stamps. */
  readonly inputsStamp?: string | undefined;
}

/**
 * Spelling on a resident PanGloss engine. Verdicts come from `check` (distinct words, in batches, cancellable
 * by a signal); suggestions come from `suggest`, one word at a time and only when asked.
 * Nothing is cached here (an `incomplete` verdict is a first answer, #447): a caller that keeps verdicts keeps them.
 * There is no gate on the engine's `state`: a pooled engine is idle until a request loads it, so "this PanGloss
 * lacks the op" is decided only by a loaded server's `unsupported_op` answer.
 */
export class SpellEngine {
  readonly #engine: PanGlossEngine;
  readonly #batch: number;
  readonly #max: number;
  readonly #casePolicy: CasePolicy;
  readonly #costTable: SpellEngineOptions["costTable"];
  readonly #onDocumentUnknown: SpellEngineOptions["onDocumentUnknown"];

  constructor(engine: PanGlossEngine, opts: SpellEngineOptions = {}) {
    this.#engine = engine;
    this.#batch = Math.min(MAX_CHECKS, Math.max(1, Math.floor(opts.batchSize ?? DEFAULT_BATCH)));
    this.#max = opts.maxSuggestions ?? 10;
    this.#casePolicy = opts.casePolicy ?? "written-then-lower";
    this.#costTable = opts.costTable;
    this.#onDocumentUnknown = opts.onDocumentUnknown;
  }

  /**
   * The loaded PanGloss holds dictionary packs (its `ready` lists `dictionaries`, #914). False while the engine
   * is not ready: a dictionary language is then left unchecked, never sent to a PanGloss that may not know it.
   */
  get dictionariesAvailable(): boolean {
    return supportsOp(this.#engine, DICTIONARIES_CAPABILITY);
  }

  /** Current `inputsStamp` reported by the loaded engine (`ready.inputsStamp`), or `undefined` when not ready or on older binaries. */
  get inputsStamp(): string | undefined {
    const st = this.#engine.state;
    return st.kind === "ready" ? st.inputsStamp : undefined;
  }

  /** Subscribes to the underlying engine's state changes (for example `inputsStamp` updates from `lexicon`). */
  onStateChange(listener: (state: EngineState) => void): () => void {
    return typeof this.#engine.onStateChange === "function"
      ? this.#engine.onStateChange(listener)
      : () => {};
  }

  /** PanGloss's recommended first-answer and final times (`ready.suggestStaging`), when this build sends them. */
  #staging(): { firstAnswerMs: number; timeoutMs: number } | undefined {
    const st = this.#engine.state;
    return st.kind === "ready" ? st.suggestStaging : undefined;
  }

  /**
   * One verdict per distinct word, in `languages` (absent: the session language). A cancelled run is the error
   * `cancelled`; a server without `check` is `unsupported_op`.
   */
  async verdicts(
    words: Iterable<string>,
    signal?: AbortSignal,
    languages?: readonly string[],
    lane: RequestLane = "interactive",
  ): Promise<Result<Map<string, CheckVerdict>>> {
    const r = await this.#collectVerdicts(words, signal, languages, lane, async (chunk, opts) => {
      const res = await this.#engine.check(chunk, opts);
      return res.ok ? { ok: true, value: { verdicts: res.value } } : res;
    });
    return r.ok ? { ok: true, value: r.value.verdicts } : r;
  }

  /** Same as `verdicts`, also returning the reply's `inputsStamp` when all batches agree on one. */
  verdictsStamped(
    words: Iterable<string>,
    signal?: AbortSignal,
    languages?: readonly string[],
    lane: RequestLane = "interactive",
  ): Promise<Result<StampedVerdicts>> {
    return this.#collectVerdicts(words, signal, languages, lane, (chunk, opts) =>
      callCheckStamped(this.#engine, chunk, opts),
    );
  }

  /**
   * PanGloss `classify` for the distinct `words`, batched so a background reader stays short (#437): one class record per
   * word, with `languages` overriding the contact languages and the reply's `inputsStamp` when all batches agree on one. A
   * stop that ends a batch with a prefix (a deadline) resumes after it; one that returns nothing is the error `timed_out`.
   * Batches answered under different `inputsStamp`s are asked again once from the start, then the error `stale_inputs`
   * (never one answer built from two). A cancelled run is the error `cancelled`; a server without `classify` is `unsupported_op`.
   */
  async classify(
    words: Iterable<string>,
    signal?: AbortSignal,
    languages?: readonly string[],
    lane: RequestLane = "interactive",
  ): Promise<Result<StampedClassification>> {
    const todo = [...new Set(words)];
    // The inputs moved while the batches ran (a word list, a policy): ask again from the start once; then say so.
    const first = await this.#classifyOnce(todo, signal, languages, lane);
    if (first.ok || first.error.code !== "stale_inputs") return first;
    return this.#classifyOnce(todo, signal, languages, lane);
  }

  async #classifyOnce(
    words: Iterable<string>,
    signal?: AbortSignal,
    languages?: readonly string[],
    lane: RequestLane = "interactive",
  ): Promise<Result<StampedClassification>> {
    const engine = this.#engine;
    if (typeof engine.classify !== "function")
      return {
        ok: false,
        error: { code: "unsupported_op", message: "this engine has no classify" },
      };
    const out = new Map<string, ClassifyResult>();
    const todo = [...new Set(words)];
    const batch = lane === "background" ? Math.min(this.#batch, BACKGROUND_BATCH) : this.#batch;
    let inputsStamp: string | undefined;
    let seenStamp = false;
    let mixedStamp = false;
    for (let i = 0; i < todo.length; ) {
      if (signal?.aborted)
        return { ok: false, error: { code: "cancelled", message: "classify cancelled" } };
      const chunk = todo.slice(i, i + batch);
      const r = await engine.classify(chunk, {
        casePolicy: this.#casePolicy,
        lane,
        ...(languages?.length ? { languages: [...languages] } : {}),
        ...(signal ? { signal } : {}),
      });
      if (!r.ok) return r;
      if (r.value.stopReason === "cancelled")
        return { ok: false, error: { code: "cancelled", message: "classify cancelled" } };
      if (r.value.results.length === 0 && chunk.length > 0)
        return {
          ok: false,
          error: {
            code: "timed_out",
            message: `classify stopped (${r.value.stopReason ?? "unknown"})`,
          },
        };
      if (!seenStamp) {
        inputsStamp = r.value.inputsStamp;
        seenStamp = true;
      } else if (inputsStamp !== r.value.inputsStamp) {
        mixedStamp = true;
      }
      r.value.results.forEach((c, j) => {
        const w = chunk[j];
        if (w !== undefined) out.set(w, c);
      });
      i += r.value.results.length;
    }
    // Batches that disagree were not answered from the same inputs, so they are not one answer.
    if (mixedStamp)
      return {
        ok: false,
        error: {
          code: "stale_inputs",
          message: "classify batches were answered under different inputs",
        },
      };
    return {
      ok: true,
      value: { results: out, ...(inputsStamp !== undefined ? { inputsStamp } : {}) },
    };
  }

  async #collectVerdicts(
    words: Iterable<string>,
    signal: AbortSignal | undefined,
    languages: readonly string[] | undefined,
    lane: RequestLane,
    ask: (chunk: string[], opts: CheckOptions) => Promise<Result<CheckReply>>,
  ): Promise<Result<StampedVerdicts>> {
    const out = new Map<string, CheckVerdict>();
    const todo = [...new Set(words)];
    // A background reader sends small batches: an interactive request waits behind at most one (#437).
    const batch = lane === "background" ? Math.min(this.#batch, BACKGROUND_BATCH) : this.#batch;
    let inputsStamp: string | undefined;
    let seenStamp = false;
    let mixedStamp = false;
    for (let i = 0; i < todo.length; i += batch) {
      if (signal?.aborted)
        return { ok: false, error: { code: "cancelled", message: "spell check cancelled" } };
      const chunk = todo.slice(i, i + batch);
      const r = await ask(chunk, {
        casePolicy: this.#casePolicy,
        lane,
        ...(languages?.length ? { languages: [...languages] } : {}),
        ...(signal ? { signal } : {}),
      });
      if (!r.ok) return r;
      if (!seenStamp) {
        inputsStamp = r.value.inputsStamp;
        seenStamp = true;
      } else if (inputsStamp !== r.value.inputsStamp) {
        mixedStamp = true;
      }
      chunk.forEach((w, j) => {
        const v = r.value.verdicts[j];
        if (!v) return;
        out.set(w, v);
      });
    }
    return {
      ok: true,
      value: {
        verdicts: out,
        ...(!mixedStamp && inputsStamp !== undefined ? { inputsStamp } : {}),
      },
    };
  }

  async suggestions(
    word: string,
    signal?: AbortSignal,
    languages?: readonly string[],
    onPartial?: (partial: SuggestLookup) => void,
    documentId?: string,
  ): Promise<SuggestLookup> {
    // A cancel while the table is being asked for ends the ask without a `suggest` request.
    const table = await this.#costTable?.(languages?.[0]);
    if (signal?.aborted) return { kind: "stopped" };
    // PanGloss's own recommended times (`ready.suggestStaging`) are the only ones asked; with none, its defaults apply.
    const staging = this.#staging();
    const stage = staging && onPartial ? { staging, onPartial } : undefined;
    let r = await this.#suggestWith(word, languages, signal, table, stage, documentId);
    if (
      !r.ok &&
      documentId !== undefined &&
      r.error.code === "bad_request" &&
      r.error.reason === "document_unknown" &&
      !signal?.aborted
    ) {
      this.#onDocumentUnknown?.(documentId);
      r = await this.#suggestWith(word, languages, signal, table, stage, undefined);
    }
    if (!r.ok)
      return r.error.code === "unsupported_op"
        ? { kind: "unavailable" }
        : r.error.code === "cancelled"
          ? { kind: "stopped" }
          : { kind: "error", error: r.error };
    const labels = labelsOf(r.value);
    return { kind: "ok", outcome: r.value, ...labels };
  }

  #suggestWith(
    word: string,
    languages: readonly string[] | undefined,
    signal: AbortSignal | undefined,
    table: CostTable | undefined,
    stage?: {
      staging: { firstAnswerMs: number };
      onPartial: (partial: SuggestLookup) => void;
    },
    documentId?: string,
  ) {
    const staging = this.#staging();
    return this.#engine.suggest(word, {
      maxSuggestions: this.#max,
      ...(staging ? { timeoutMs: staging.timeoutMs } : {}),
      ...(stage
        ? {
            firstAnswerMs: stage.staging.firstAnswerMs,
            // A first answer that comes after the ask was ended (an edit, a cancel, a close) is never shown.
            onPartial: (o: SuggestOutcome) =>
              !signal?.aborted &&
              stage.onPartial({
                kind: "ok",
                outcome: o,
                ...labelsOf(o),
                stillLooking: true,
              }),
          }
        : {}),
      ...(table ? { costTable: table } : {}),
      ...(documentId !== undefined ? { documentId } : {}),
      ...(languages?.length ? { languages: [...languages] } : {}),
      ...(signal ? { signal } : {}),
    });
  }

  /**
   * Up to 3 ranked stems, each with its ranked classes, that make `word` parse (PanGloss `stems`), asked when the
   * menu opens, bounded by PanGloss's own `stems` time (1 s by default); Vern sets no deadline. Nothing is cached: an answer depends on the session's
   * lexicon, which an accepted stem changes.
   */
  async stemChoices(word: string, signal?: AbortSignal): Promise<StemLookup> {
    const r = await this.#engine.stems([word], {
      limit: STEM_CHOICES,
      ...(signal ? { signal } : {}),
    });
    if (!r.ok) {
      if (r.error.code === "unsupported_op") return { kind: "unavailable" };
      return r.error.code === "cancelled" ? { kind: "stopped" } : { kind: "error", error: r.error };
    }
    if (!r.value.complete) return { kind: "stopped" };
    return { kind: "ok", choices: r.value.results[0]?.choices ?? [] };
  }

  /** The grammar's stem classes (PanGloss `inventory`); Vern sets no deadline and the Other... form has no cancel, so PanGloss's own limit (10 s) ends it. Never cached. */
  async stemClasses(signal?: AbortSignal): Promise<StemClassLookup> {
    const r = await this.#engine.inventory(signal ? { signal } : {});
    if (!r.ok) {
      if (r.error.code === "unsupported_op") return { kind: "unavailable" };
      return r.error.code === "cancelled" ? { kind: "stopped" } : { kind: "error", error: r.error };
    }
    if (!r.value.complete) return { kind: "stopped" };
    return r.value.stemClasses === undefined
      ? { kind: "cannotAdd" }
      : { kind: "ok", classes: r.value.stemClasses };
  }

  /** The "Other..." preview: does `word` parse with `stem` added in `cls`? `unsupported_op` where `stems` is absent. */
  stemPreview(
    word: string,
    stem: string,
    cls: ClassSignature,
    signal?: AbortSignal,
  ): Promise<Result<StemPreview>> {
    return this.#engine.stemPreview(word, stem, cls, signal ? { signal } : {});
  }
}
