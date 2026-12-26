import type { ClassSignature, LexiconDocument } from "./roots/types.ts";
import type {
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

/** The one interface every view uses. Backends: `pangloss serve` now, WASM later. */
/** `content` is `lexiconContent` of the document; `notice` what PanGloss said it cannot use of it, once it has answered. */
export interface SentLexicon {
  content: string;
  notice?: string | undefined;
}

export interface PanGlossEngine {
  readonly state: EngineState;
  /** Called on every state change; returns an unsubscribe function. */
  onStateChange(listener: (state: EngineState) => void): () => void;
  /** Load a project. Backends only read it; they never write. Reloading replaces the old one. */
  loadProject(path: string): Promise<Result<void>>;
  /** Analyze one word. `full` (default) returns morphs; `light` returns status and signature. */
  analyze(word: string, opts?: AnalyzeOptions): Promise<Result<WordAnalysis>>;
  /**
   * The untraced parse (`parse` with `analyses: true`): each reading's morph ids and no trace, one to two orders of
   * magnitude cheaper than `analyze(full)`. A search settles its survivors with this and traces only the words it
   * confirmed. An aborted `opts.signal` returns the error code `cancelled`.
   */
  readings(word: string, opts?: ReadingsOptions): Promise<Result<WordReadings>>;
  /**
   * PanGloss's `screen` op with one query: for each wordform, whether some analysis could use one of the
   * ORed `objects` (`maybe`), provably cannot (`no`) or the FST cannot tell (`undecided`), and how the query
   * was taken. FST only; a `maybe` is confirmed by `analyze`. A server whose `ready` does not list `screen`
   * answers `unsupported_op`. A run a bound or a cancel stopped is an error with that code (`work_limit`,
   * `deadline`, `cancelled`), never a partial list: a missing row is not a `no`. `build_deadline` is a
   * `deadline` that stopped the first cascade build; nothing was kept.
   */
  screen(
    objects: ScreenObject[],
    words: string[],
    opts?: ScreenOptions,
  ): Promise<Result<ScreenResult>>;
  /**
   * PanGloss's `segment` op: which characters form or join words, and the words of a text, judged by
   * the loaded project's writing systems. The answer type follows `request.mode`. An aborted
   * `opts.signal` cancels the request in PanGloss and returns the error code `cancelled`; a segmentation a
   * bound stopped (`work_limit`, `deadline`, ...) is an error with that code, never a partial list.
   */
  segment<R extends SegmentRequest>(
    request: R,
    opts?: RequestOptions,
  ): Promise<Result<SegmentResult<R>>>;
  /**
   * One spelling verdict per word, in order (PanGloss `check`). A server whose `ready` does not list `check`
   * answers the error code `unsupported_op` (there is no parse-based substitute); callers gate on
   * `supportsOp(engine, "check")`. An aborted `opts.signal` returns the error code `cancelled`.
   */
  check(words: string[], opts?: CheckOptions): Promise<Result<CheckVerdict[]>>;
  /** Same `check` request, returning the reply's `inputsStamp` alongside the verdicts (PanGloss #1397). */
  checkStamped?(words: string[], opts?: CheckOptions): Promise<Result<CheckReply>>;
  /**
   * PanGloss serve op `classify` (v0.48.0, #1462): each word into one of twelve buckets (accepted, ignored, non-word,
   * encoding-defect, other-script, wrong-script, mixed-script, out-of-inventory, other-language, likely-typo, incomplete,
   * unknown) by the session's grammar, word lists, text policy and contact languages. `opts.languages` overrides the
   * contact languages for this request. Results are in input order; a deadline or cancel returns the processed prefix with
   * `complete: false`. An aborted `opts.signal` returns the error code `cancelled`. A server whose `ready` does not list
   * `classify` answers `unsupported_op`; callers gate on `supportsOp(engine, "classify")`. Optional so a minimal test
   * double need not carry it.
   */
  classify?(words: string[], opts?: ClassifyOptions): Promise<Result<ClassifyOutcome>>;
  /**
   * Corrections for one word (PanGloss `suggest`). A server whose `ready` does not list `suggest` answers the
   * error code `unsupported_op`; callers gate on `supportsOp(engine, "suggest")` first.
   */
  suggest(word: string, opts?: SuggestOptions): Promise<Result<SuggestOutcome>>;
  /**
   * Root proposals for unknown words (PanGloss `stems`, batch): up to `STEMS_MAX_WORDS` words, each with up to
   * `opts.limit` choices, results in input order. A stop returns the finished prefix (`complete: false`). A server
   * whose `ready` does not list `stems` answers `unsupported_op`; callers gate on `supportsOp(engine, "stems")`.
   */
  stems(words: string[], opts?: StemsOptions): Promise<Result<StemsOutcome>>;
  /**
   * The same op in its preview mode (`stems {word, stem, class}`, single word): does `word` parse when `stem` is
   * added in `cls`? Answers `unsupported_op` where `stems` is not listed.
   */
  stemPreview(
    word: string,
    stem: string,
    cls: ClassSignature,
    opts?: RequestOptions,
  ): Promise<Result<StemPreview>>;
  /**
   * PanGloss serve op `inventory` (stem classes from v0.39.26 and `featureAbbreviations` from v0.46.0). Answers
   * `unsupported_op` where `ready` does not list `inventory`; callers gate on `supportsOp(engine, "inventory")`.
   */
  inventory(opts?: RequestOptions): Promise<Result<InventoryOutcome>>;
  /**
   * PanGloss serve op `lexicon`: replaces the session's supplied LexiconDocument (sent as `toWire(doc)`, exactly the
   * schemaVersion 2 keys), so `check` accepts a just-added stem on the next call with no restart. The answer says
   * which stems PanGloss cannot use (`inactive`). A server that does not list `lexicon` answers `unsupported_op`;
   * callers gate on `supportsOp(engine, "lexicon")` where they would rather not ask.
   */
  lexicon(doc: LexiconDocument, opts?: RequestOptions): Promise<Result<LexiconReport>>;
  /**
   * PanGloss serve op `keyboardCostTable` (v0.44.0, #1052): the cost table of a CLDR `layout`, of a `language`'s
   * layout or of a Keyman `kmx`, ready for `suggest`'s `costTable`. It reads no grammar. The request names one input
   * and never none (PanGloss would answer US QWERTY). `unknown_keyboard` is a `language` or `layout` with no CLDR
   * layout (an answer, not a fault); a server that does not list `keyboardCostTable` answers `unsupported_op`.
   * Optional so a minimal test double need not carry it; every engine of this package does.
   */
  keyboardCostTable?(
    request: KeyboardCostTableRequest,
    opts?: RequestOptions,
  ): Promise<Result<KeyboardCostTable>>;
  /**
   * PanGloss serve op `lexiconEntry` (v0.52.0, #1751): resolves full lexicon entries by entry, sense, or MSA GUIDs.
   */
  lexiconEntry?(opts?: LexiconEntryOptions): Promise<Result<LexiconEntryOutcome>>;
  /**
   * PanGloss serve op `lexiconSuppliedRoots` (v0.53.0, #1688): lists entry IDs of active supplied roots,
   * optionally filtered by `class` and exact whole `gloss`.
   */
  lexiconSuppliedRoots?(
    opts?: LexiconSuppliedRootsOptions,
  ): Promise<Result<LexiconSuppliedRootsOutcome>>;
  /**
   * PanGloss serve op `lexiconSearch` (v0.46.0, #1310 v1+v2; extended v0.52.0 #1715): searches the grammar's senses/MSAs and active
   * supplied stems by form, allomorph, citationForm, gloss or feature with facet counts and fuzzy suggestions.
   */
  lexiconSearch?(query: string, opts?: LexiconSearchOptions): Promise<Result<LexiconSearchOutcome>>;
  /**
   * PanGloss serve op `templates` (v0.46.0, #1309): inflectional templates and slot-grouped affixes,
   * optionally filtered by FieldWorks POS GUID, abbreviation, or name.
   */
  templates?(pos?: string, opts?: TemplatesOptions): Promise<Result<TemplatesOutcome>>;
  /**
   * PanGloss serve op `generate` (v0.46.0): synthesizes surface words from authored root + morpheme
   * identities, with optional derivation traces and `morphSpans`.
   */
  generate?(req: GenerateRequest, opts?: RequestOptions): Promise<Result<GenerateOutcome>>;
  /**
   * PanGloss serve op `wordLists` (v0.45.0, #1328): replaces one language's accepted and ignored words, sent as a
   * `pangloss-word-lists/v2` document. An empty document clears the language. The language must be one the project holds
   * (else `bad_request` with `reason: "language"`). The engine keeps the latest request per language and sends it again
   * to a serve it starts afterwards, so a respawn never loses the lists. The reply's `inputsStamp` changes the
   * engine's state, as `lexicon`'s does. A server that does not list `wordLists` answers `unsupported_op`.
   * Optional so a minimal test double need not carry it; every engine of this package does.
   */
  wordLists?(request: WordListsRequest, opts?: RequestOptions): Promise<Result<WordListsReport>>;
  /**
   * Lossless TOML patch on a `pangloss-word-lists/v2` document (`wordLists` with `mode: "patch"`, PanGloss #1746,
   * v0.54.0). Read-only: does not change session state, `acceptedWordList`, or `inputsStamp`.
   */
  patchWordLists?(
    request: WordListsPatchRequest,
    opts?: RequestOptions,
  ): Promise<Result<WordListsReport>>;
  /**
   * The `document` the serve running now last took for a language; undefined when none is running or it took none since
   * it started. Never starts one.
   */
  acceptedWordList?(language: string): string | undefined;
  /**
   * The roots the serve running now was last sent, at its start or since, and did not refuse; undefined when none is
   * running or it was sent none. Never starts one.
   */
  sentLexicon?(): SentLexicon | undefined;
  /**
   * PanGloss serve op `textPolicy` (v0.48.0, #1460): reads (`get`), replaces (`set`, a `pangloss-text-policy/v1` document or
   * path) or removes (`clear`) the workspace layer of the session's text policy, and answers the merged policy with the
   * origin of each key. It holds one policy for the session: a document naming another `language` than the session's is
   * `bad_request` with `reason: "language"`. The reply's `inputsStamp` changes the engine's state, as `wordLists`'s does.
   * The engine never keeps a `set` to send again: the host's files are read at every start (`ServeEngineOptions.textPolicy`).
   * A server that does not list `textPolicy` answers `unsupported_op`. Optional so a minimal test double need not carry it.
   */
  textPolicy?(
    request: TextPolicyRequest,
    opts?: RequestOptions,
  ): Promise<Result<TextPolicyOutcome>>;
  /**
   * PanGloss serve op `documentStats` (v0.55.0): maintains live open-document word counts (with
   * `maxChecks: 0` for zero-parse surface counting) and closes them with `close: true`.
   * Does not mutate grammar, word lists, or text policy.
   */
  documentStats?(
    request: DocumentStatsRequest,
    opts?: RequestOptions,
  ): Promise<Result<DocumentStatsOutcome>>;
  /**
   * Lossless TOML patch on a `pangloss-text-policy/v1` document (`textPolicy` with `mode: "patch"`, PanGloss #1746,
   * v0.54.0). Read-only: does not change session state, cached verdicts, or `inputsStamp`.
   */
  patchTextPolicy?(
    request: TextPolicyPatchRequest,
    opts?: RequestOptions,
  ): Promise<Result<TextPolicyOutcome>>;
  dispose(): Promise<void>;
}

/** Whether the engine's loaded server lists `op` in its `ready` capabilities. False until ready. */
export function supportsOp(engine: Pick<PanGlossEngine, "state">, op: string): boolean {
  const st = engine.state;
  return st.kind === "ready" && (st.capabilities?.includes(op) ?? false);
}

/** Calls `engine.checkStamped`, falling back to `engine.check` when a minimal test mock omits `checkStamped`. */
export async function callCheckStamped(
  engine: Pick<PanGlossEngine, "check" | "checkStamped">,
  words: string[],
  opts?: CheckOptions,
): Promise<Result<CheckReply>> {
  if (typeof engine.checkStamped === "function") return engine.checkStamped(words, opts);
  const r = await engine.check(words, opts);
  return r.ok ? { ok: true, value: { verdicts: r.value } } : r;
}

/** The requests a background reader makes: scanning, checking, searching and proposing, never a person's menu. */
export type BackgroundOps =
  | "analyze"
  | "readings"
  | "screen"
  | "segment"
  | "check"
  | "checkStamped"
  | "classify"
  | "stems";

/**
 * `engine` with these requests sent in the background lane (#437). A workspace scan, the Word Report and the other
 * background readers hold their engine through this, so a quick fix or a hover is sent ahead of them.
 */
export function inBackground<K extends BackgroundOps>(
  engine: Pick<PanGlossEngine, K>,
): Pick<PanGlossEngine, K> {
  const lane = "background" as const;
  const e = engine as Pick<PanGlossEngine, BackgroundOps>;
  const all: Partial<Pick<PanGlossEngine, BackgroundOps>> = {
    analyze: (word, opts) => e.analyze(word, { ...opts, lane }),
    readings: (word, opts) => e.readings(word, { ...opts, lane }),
    screen: (objects, words, opts) => e.screen(objects, words, { ...opts, lane }),
    segment: (request, opts) => e.segment(request, { ...opts, lane }),
    check: (words, opts) => e.check(words, { ...opts, lane }),
    checkStamped: (words, opts) => callCheckStamped(e, words, { ...opts, lane }),
    stems: (words, opts) => e.stems(words, { ...opts, lane }),
    classify: (words, opts) =>
      e.classify
        ? e.classify(words, { ...opts, lane })
        : Promise.resolve({
            ok: false as const,
            error: { code: "unsupported_op", message: "this engine has no classify" },
          }),
  };
  // Only the requests `engine` has: a caller's Pick of one method gets that method.
  return Object.fromEntries(Object.entries(all).filter(([k]) => k in engine)) as Pick<
    PanGlossEngine,
    K
  >;
}
