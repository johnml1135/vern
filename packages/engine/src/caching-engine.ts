import type { CasePolicy } from "./config/types.ts";
import { callCheckStamped, type PanGlossEngine, type SentLexicon } from "./engine.ts";
import { fail } from "./internal/util.ts";
import type { ClassSignature, LexiconDocument } from "./roots/types.ts";
import type {
  AnalysisDetail,
  AnalyzeOptions,
  CheckOptions,
  CheckReply,
  CheckVerdict,
  ClassifyOptions,
  ClassifyOutcome,
  DocumentStatsOutcome,
  DocumentStatsRequest,
  EngineState,
  GenerateOutcome,
  GenerateRequest,
  InventoryOutcome,
  KeyboardCostTable,
  KeyboardCostTableRequest,
  LexiconEntryOptions,
  LexiconEntryOutcome,
  LexiconReport,
  LexiconSearchOptions,
  LexiconSearchOutcome,
  LexiconSuppliedRootsOptions,
  LexiconSuppliedRootsOutcome,
  ReadingsOptions,
  RequestOptions,
  Result,
  ScreenObject,
  ScreenOptions,
  ScreenResult,
  SegmentRequest,
  SegmentResult,
  StemPreview,
  StemsOptions,
  StemsOutcome,
  SuggestOptions,
  SuggestOutcome,
  TemplatesOptions,
  TemplatesOutcome,
  TextPolicyOutcome,
  TextPolicyPatchRequest,
  TextPolicyRequest,
  WordAnalysis,
  WordListsPatchRequest,
  WordListsReport,
  WordListsRequest,
  WordReadings,
} from "./types.ts";

/** A parse that says something about the word; an error, a cap or an unfinished parse is asked again. */
const FINISHED = ["ok", "no-parse", "invalid-shape"];

export const DEFAULT_CACHE_LIMIT = 5000;

/** Whole screens kept: a search repeated or refined over the same words asks for the same answer. */
export const SCREEN_CACHE_LIMIT = 16;

/**
 * The in-session memo of word analyses (#74), at the engine seam: wraps any engine and answers `analyze` from
 * memory while the grammar it reports is unchanged. This is the only place that decides when an analysis may be
 * reused; the panel, hover and search all take their engine through it.
 *
 * - Key: the project, `grammarId` and `configHash` from the engine's `ready` state (O10), so a root or config
 *   change, or a reload, can never serve an old answer. An engine that is not ready, reports no grammar, or says
 *   it is not `cacheable` (a `+unknown` build) is passed through uncached.
 * - Stores only finished, uncapped, successful parses; one request per word and detail is in flight at a time;
 *   a `full` result satisfies a `light` request.
 *
 * - `screen` answers (query and wordforms, whole) are kept the same way under the same grammar identity: only a
 *   completed, successful, followed-or-absent screen, and only when the engine reports a cacheable grammar; a stopped or failed one
 *   is asked again.
 *
 * It keeps breakdowns and lives for the session. It is not the persistent verdict store of O21/O47, which lives in
 * PanGloss and holds surface-form verdicts only.
 */
export class CachingEngine implements PanGlossEngine {
  readonly #inner: PanGlossEngine;
  readonly #limit: number;
  readonly #cache = new Map<string, WordAnalysis>();
  readonly #inflight = new Map<string, Promise<Result<WordAnalysis>>>();
  readonly #screens = new Map<string, ScreenResult>();
  readonly #templates = new Map<string, TemplatesOutcome>();
  #grammar: string | undefined;
  /** How many times PanGloss took new Added stems: an answer asked for before the latest is not remembered. */
  #lexicons = 0;
  readonly #lexiconListeners = new Set<() => void>();

  constructor(inner: PanGlossEngine, opts: { limit?: number } = {}) {
    this.#inner = inner;
    this.#limit = opts.limit ?? DEFAULT_CACHE_LIMIT;
  }

  get state(): EngineState {
    return this.#inner.state;
  }

  onStateChange(listener: (state: EngineState) => void): () => void {
    return this.#inner.onStateChange(listener);
  }

  loadProject(path: string): Promise<Result<void>> {
    return this.#inner.loadProject(path);
  }

  async screen(
    objects: ScreenObject[],
    words: string[],
    opts?: ScreenOptions,
  ): Promise<Result<ScreenResult>> {
    const identity = this.#identity();
    if (identity === undefined) return this.#inner.screen(objects, words, opts);
    const key = JSON.stringify([objects, words, opts?.casePolicy ?? null]);
    const hit = this.#screens.get(key);
    if (hit) {
      this.#screens.delete(key);
      this.#screens.set(key, hit);
      return { ok: true, value: structuredClone(hit) };
    }
    const r = await this.#inner.screen(objects, words, opts);
    // Only what the grammar in force at the start produced.
    // A refused query says the build or the ids failed, not what the words are; it is asked again.
    if (r.ok && r.value.status.state !== "refused" && identity === this.#identity()) {
      this.#screens.set(key, structuredClone(r.value));
      while (this.#screens.size > SCREEN_CACHE_LIMIT) {
        const oldest = this.#screens.keys().next().value;
        if (oldest === undefined) break;
        this.#screens.delete(oldest);
      }
    }
    return r;
  }

  stems(words: string[], opts?: StemsOptions): Promise<Result<StemsOutcome>> {
    return this.#inner.stems(words, opts);
  }

  stemPreview(
    word: string,
    stem: string,
    cls: ClassSignature,
    opts?: RequestOptions,
  ): Promise<Result<StemPreview>> {
    return this.#inner.stemPreview(word, stem, cls, opts);
  }

  inventory(opts?: RequestOptions): Promise<Result<InventoryOutcome>> {
    return this.#inner.inventory(opts);
  }

  /** A keyboard's table depends on no grammar and no lexicon: nothing here is remembered or dropped for it. */
  keyboardCostTable(
    request: KeyboardCostTableRequest,
    opts?: RequestOptions,
  ): Promise<Result<KeyboardCostTable>> {
    return this.#inner.keyboardCostTable
      ? this.#inner.keyboardCostTable(request, opts)
      : Promise.resolve(fail("unsupported_op", "this engine has no keyboardCostTable"));
  }

  sentLexicon(): SentLexicon | undefined {
    return this.#inner.sentLexicon?.();
  }

  acceptedWordList(language: string): string | undefined {
    return this.#inner.acceptedWordList?.(language);
  }

  /**
   * Word lists are read after PanGloss's verdict cache and are no part of a parse or a screen: nothing remembered here is
   * dropped for them.
   */
  wordLists(request: WordListsRequest, opts?: RequestOptions): Promise<Result<WordListsReport>> {
    return this.#inner.wordLists
      ? this.#inner.wordLists(request, opts)
      : Promise.resolve(fail("unsupported_op", "this engine has no wordLists"));
  }

  /** Lossless TOML patch is read-only and never invalidates cached analyses or screens. */
  patchWordLists(
    request: WordListsPatchRequest,
    opts?: RequestOptions,
  ): Promise<Result<WordListsReport>> {
    if (this.#inner.patchWordLists) return this.#inner.patchWordLists(request, opts);
    return this.#inner.wordLists
      ? this.#inner.wordLists({ ...request, mode: "patch" }, opts)
      : Promise.resolve(fail("unsupported_op", "this engine has no wordLists"));
  }

  /**
   * A changed text policy can change what a word is, so every remembered analysis and screen is dropped with it (as with
   * `lexicon`). An unchanged one, a `mode: "patch"`, or a refusal, drops nothing. The inner engine's `inputsStamp`
   * already tells the callers.
   */
  async textPolicy(
    request: TextPolicyRequest,
    opts?: RequestOptions,
  ): Promise<Result<TextPolicyOutcome>> {
    if (!this.#inner.textPolicy) return fail("unsupported_op", "this engine has no textPolicy");
    const r = await this.#inner.textPolicy(request, opts);
    if (request.mode !== "patch" && r.ok && r.value.changed) {
      this.#cache.clear();
      this.#screens.clear();
      this.#inflight.clear();
    }
    return r;
  }

  /** Lossless TOML patch is read-only and never invalidates cached analyses or screens. */
  patchTextPolicy(
    request: TextPolicyPatchRequest,
    opts?: RequestOptions,
  ): Promise<Result<TextPolicyOutcome>> {
    if (this.#inner.patchTextPolicy) return this.#inner.patchTextPolicy(request, opts);
    return this.#inner.textPolicy
      ? this.#inner.textPolicy({ ...request, mode: "patch" }, opts)
      : Promise.resolve(fail("unsupported_op", "this engine has no textPolicy"));
  }

  /** Entries reflect active lexicon state, so `lexiconEntry` is passed through without caching. */
  lexiconEntry(opts?: LexiconEntryOptions): Promise<Result<LexiconEntryOutcome>> {
    return this.#inner.lexiconEntry
      ? this.#inner.lexiconEntry(opts)
      : Promise.resolve(fail("unsupported_op", "this engine has no lexiconEntry"));
  }

  /** Active supplied roots change per `lexicon` op, so `lexiconSuppliedRoots` is never cached here. */
  lexiconSuppliedRoots(
    opts?: LexiconSuppliedRootsOptions,
  ): Promise<Result<LexiconSuppliedRootsOutcome>> {
    return this.#inner.lexiconSuppliedRoots
      ? this.#inner.lexiconSuppliedRoots(opts)
      : Promise.resolve(fail("unsupported_op", "this engine has no lexiconSuppliedRoots"));
  }

  /** Active supplied stems change per `lexicon` op, so `lexiconSearch` is never cached here. */
  lexiconSearch(query: string, opts?: LexiconSearchOptions): Promise<Result<LexiconSearchOutcome>> {
    return this.#inner.lexiconSearch
      ? this.#inner.lexiconSearch(query, opts)
      : Promise.resolve(fail("unsupported_op", "this engine has no lexiconSearch"));
  }

  /** Inflectional templates are fixed per grammar (`lexicon` never changes them); cached per `(identity, pos ?? "")`. */
  async templates(pos?: string, opts?: TemplatesOptions): Promise<Result<TemplatesOutcome>> {
    if (!this.#inner.templates) {
      return fail("unsupported_op", "this engine has no templates");
    }
    const identity = this.#identity();
    const bounded =
      opts?.signal !== undefined ||
      opts?.maxWork !== undefined ||
      opts?.wordTimeoutMs !== undefined ||
      opts?.maxMemMib !== undefined;
    if (identity === undefined || bounded || pos === "") {
      return this.#inner.templates(pos, opts);
    }
    const key = pos ?? "";
    const hit = this.#templates.get(key);
    if (hit) return { ok: true, value: structuredClone(hit) };
    const r = await this.#inner.templates(pos, opts);
    if (r.ok && identity === this.#identity()) {
      this.#templates.set(key, structuredClone(r.value));
    }
    return r;
  }

  /** `generate` depends on user-selected morphemes and attested lists; always passed through uncached. */
  generate(req: GenerateRequest, opts?: RequestOptions): Promise<Result<GenerateOutcome>> {
    return this.#inner.generate
      ? this.#inner.generate(req, opts)
      : Promise.resolve(fail("unsupported_op", "this engine has no generate"));
  }

  /** `documentStats` never mutates grammar, word lists, or text policy; pass through uncached without invalidation. */
  documentStats(
    request: DocumentStatsRequest,
    opts?: RequestOptions,
  ): Promise<Result<DocumentStatsOutcome>> {
    return this.#inner.documentStats
      ? this.#inner.documentStats(request, opts)
      : Promise.resolve(fail("unsupported_op", "this engine has no documentStats"));
  }

  /** A new lexicon changes what parses, so every remembered analysis and screen is dropped with it. */
  async lexicon(doc: LexiconDocument, opts?: RequestOptions): Promise<Result<LexiconReport>> {
    const r = await this.#inner.lexicon(doc, opts);
    if (r.ok) {
      this.#cache.clear();
      this.#screens.clear();
      this.#inflight.clear();
      this.#lexicons++;
      for (const l of this.#lexiconListeners) l();
    }
    return r;
  }

  /**
   * Heard each time PanGloss takes new Added stems through this engine: every save and every changed roots file goes
   * through `lexicon`, so a view that shows an answer needs to listen only here.
   */
  onLexicon(listener: () => void): () => void {
    this.#lexiconListeners.add(listener);
    return () => this.#lexiconListeners.delete(listener);
  }

  check(words: string[], opts?: CheckOptions): Promise<Result<CheckVerdict[]>> {
    return this.#inner.check(words, opts);
  }

  checkStamped(words: string[], opts?: CheckOptions): Promise<Result<CheckReply>> {
    return callCheckStamped(this.#inner, words, opts);
  }

  /**
   * Not remembered: PanGloss keeps no cross-request memo either, and an answer depends on the word lists, the text policy
   * and the contact languages as well as the grammar, so the caller reads the reply's `inputsStamp`.
   */
  classify(words: string[], opts?: ClassifyOptions): Promise<Result<ClassifyOutcome>> {
    const inner = this.#inner;
    return inner.classify
      ? inner.classify(words, opts)
      : Promise.resolve(fail("unsupported_op", "this engine has no classify"));
  }

  suggest(word: string, opts?: SuggestOptions): Promise<Result<SuggestOutcome>> {
    return this.#inner.suggest(word, opts);
  }

  segment<R extends SegmentRequest>(
    request: R,
    opts?: RequestOptions,
  ): Promise<Result<SegmentResult<R>>> {
    return this.#inner.segment(request, opts);
  }

  /** Forgets every memoised answer now (the serve behind it stopped, so they would only pin memory). */
  clear(): void {
    this.#screens.clear();
    this.#cache.clear();
    this.#inflight.clear();
    this.#templates.clear();
    this.#grammar = undefined;
  }

  dispose(): Promise<void> {
    this.clear();
    return this.#inner.dispose();
  }

  /** The identity of the grammar in force now, or undefined when answers are not reused. Opaque; compare for equality. */
  get grammar(): string | undefined {
    return this.#identity();
  }

  /** A finished cached result for `word`, now and synchronously; a `full` one satisfies `light`. Never asks the engine. A hit counts as use (LRU). */
  peek(
    word: string,
    detail: AnalysisDetail = "full",
    casePolicy?: CasePolicy,
  ): WordAnalysis | undefined {
    if (this.#identity() === undefined) return undefined;
    for (const d of detail === "light" ? (["full", "light"] as const) : (["full"] as const)) {
      const key = keyOf(word, d, casePolicy);
      const hit = this.#cache.get(key);
      if (hit) {
        // A hit makes the entry the newest, so eviction drops what was used longest ago.
        this.#cache.delete(key);
        this.#cache.set(key, hit);
        return hit;
      }
    }
    return undefined;
  }

  #identity(): string | undefined {
    const st = this.#inner.state;
    const g = st.kind === "ready" ? st.grammar : undefined;
    const id = g?.cacheable
      ? `${st.kind === "ready" ? st.project : ""}\0${g.grammarId}\0${g.configHash ?? ""}`
      : undefined;
    if (id !== this.#grammar) {
      this.#screens.clear();
      this.#cache.clear();
      this.#inflight.clear();
      this.#templates.clear();
      this.#grammar = id;
    }
    return id;
  }

  /** Untraced readings are as cheap as a lookup, so they are not memoised. */
  readings(word: string, opts?: ReadingsOptions): Promise<Result<WordReadings>> {
    return this.#inner.readings(word, opts);
  }

  async analyze(word: string, opts: AnalyzeOptions = {}): Promise<Result<WordAnalysis>> {
    const identity = this.#identity();
    if (identity === undefined) return this.#inner.analyze(word, opts);
    const detail: AnalysisDetail = opts.detail ?? "full";
    const hit = this.peek(word, detail, opts.casePolicy);
    if (hit) return { ok: true, value: hit };
    const key = keyOf(word, detail, opts.casePolicy);
    // A request with its own signal must be cancellable on its own, so it never shares one. A background run
    // is not shared with an interactive caller either: it would wait in the background lane (#437).
    const flight = opts.lane === "background" ? `${key}\0background` : key;
    const shared = opts.signal ? undefined : this.#inflight.get(flight);
    if (shared) return shared;
    const lexicons = this.#lexicons;
    const run = this.#inner.analyze(word, { ...opts, detail }).then((r) => {
      // Only what the grammar and Added stems in force at the start produced.
      if (
        r.ok &&
        !r.value.capped &&
        FINISHED.includes(r.value.status) &&
        identity === this.#identity() &&
        lexicons === this.#lexicons
      )
        this.#remember(key, r.value);
      return r;
    });
    if (!opts.signal) {
      this.#inflight.set(flight, run);
      const done = () => {
        if (this.#inflight.get(flight) === run) this.#inflight.delete(flight);
      };
      run.then(done, done);
    }
    return run;
  }

  #remember(key: string, value: WordAnalysis): void {
    this.#cache.delete(key);
    this.#cache.set(key, value);
    while (this.#cache.size > this.#limit) {
      const oldest = this.#cache.keys().next().value;
      if (oldest === undefined) break;
      this.#cache.delete(oldest);
    }
  }
}

const keyOf = (word: string, detail: AnalysisDetail, casePolicy?: CasePolicy) =>
  `${detail}\0${casePolicy ?? ""}\0${word}`;
