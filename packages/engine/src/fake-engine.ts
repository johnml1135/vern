import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DOCUMENT_STATS_MAX_ID_BYTES } from "./document-stats.ts";
import type { PanGlossEngine } from "./engine.ts";
import { fakePatchTextPolicy, fakePatchWordLists, formatWordListsToml } from "./fake-patch.ts";
import { fakeSegment } from "./fake-segment.ts";
import { fail } from "./internal/util.ts";
import type { ClassSignature, LexiconDocument } from "./roots/types.ts";
import { morphMatches } from "./search/query.ts";
import { parseTextPolicyDelta, policyKey, TextPolicyError } from "./spell/text-policy.ts";
import { parseWordListsToml, type WordLists, WordListsError } from "./spell/wordlists.ts";
import type {
  AnalyzeOptions,
  CheckOptions,
  CheckReply,
  CheckStatus,
  CheckVerdict,
  ClassifyBucket,
  ClassifyOptions,
  ClassifyOutcome,
  ClassifyResult,
  CostTable,
  DocumentStatsLimits,
  DocumentStatsOutcome,
  DocumentStatsRequest,
  EngineState,
  FeatureAbbreviations,
  GenerateOutcome,
  GenerateRequest,
  InventoryOutcome,
  KeyboardCostTable,
  KeyboardCostTableRequest,
  KmxRecovery,
  LexiconEntryItem,
  LexiconEntryOptions,
  LexiconEntryOutcome,
  LexiconFacetCounts,
  LexiconReport,
  LexiconSearchOptions,
  LexiconSearchOutcome,
  LexiconSearchRow,
  LexiconSuppliedRootsOptions,
  LexiconSuppliedRootsOutcome,
  NonWordRules,
  NonWordRulesProvenance,
  ReadingsOptions,
  ReadyDiagnostic,
  RequestOptions,
  Result,
  ScreenObject,
  ScreenOptions,
  ScreenResult,
  ScriptFix,
  SegmentRequest,
  SegmentResult,
  StemCandidate,
  StemChoice,
  StemClassEntry,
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
import { NON_WORD_RULE_KEYS, STEMS_BATCH_CAPABILITY, STEMS_MAX_WORDS } from "./types.ts";

/** A fake proposal: `info` (the reply's `classInfo` entries) is derived from each class's part of speech when left out. */
export type FakeStemChoice = Omit<StemChoice, "info"> & { info?: StemChoice["info"] };

const withInfo = (c: FakeStemChoice): StemChoice => ({
  ...c,
  info:
    c.info ??
    Object.fromEntries(
      c.classes.map((k) => [
        k.id,
        { name: k.pos?.label ?? "(no part of speech)", parts: [], sampleRoots: [] },
      ]),
    ),
});

/** A layout the fake's `keyboardCostTable` knows: the CLDR id and name, the languages mapped to it. */
export interface FakeKeyboard {
  layout: string;
  layoutName: string;
  /** BCP 47 tags whose default layout this is (an exact tag, or the language of a longer one). */
  languages?: string[];
  /** The language map marks the pick as a guess. */
  uncertain?: boolean;
}

export interface FakeEngineData {
  /**
   * The layouts `keyboardCostTable` answers. Present means the fake lists `keyboardCostTable`; a `layout` or
   * `language` it does not map is `unknown_keyboard`, as in PanGloss. Absent: the op is not listed (`unsupported_op`).
   */
  keyboards?: FakeKeyboard[];
  /** What the fake's `.kmx` reader says it recovered (default: 20 keys, no deadkeys). */
  kmxRecovery?: Partial<KmxRecovery>;
  analyses: Record<string, WordAnalysis>;
  known: string[];
  /** Corrections per misspelled word; absent means this fake lacks `suggest`. */
  suggestions?: Record<string, string[]>;
  /** Words PanGloss would call `wrong-script`, with their fix (#1051); absent means the fake never says so. */
  wrongScript?: Record<string, ScriptFix>;
  /** Make `ready` say the screen is unavailable (`no-screen`) or refused for this grammar (`refused`). */
  screen?: "no-screen" | "refused";
  /**
   * Root proposals per unknown word (`stems`). Present means the fake lists `stems` and `lexicon`; a word with
   * choices is rejected by `check` until a `lexicon` document holds one of its (stem, class) choices.
   */
  stems?: Record<string, FakeStemChoice[]>;
  /** Most words one `stems` call answers before it stops with `deadline` (the finished prefix). Absent: all. */
  stemsPerCall?: number;
  /**
   * Whether `word` parses with `stem` added in class `classId` (the "Other..." preview). Absent: it parses when
   * `stems[word]` holds that (stem, class).
   */
  previewParses?: (word: string, stem: string, classId: string) => boolean;
  /**
   * What `inventory` lists as `stemClasses`. Absent: the fake's `--describe` does not say `inventory` answers
   * `stemClasses` (it answers `unsupported_op` unless `featureAbbreviations` is set). `"none"`: it does, and the
   * answer omits the field (the grammar cannot hold added stems). A list, possibly empty: it does, and the answer holds it.
   */
  stemClasses?: StemClassEntry[] | "none";
  /** Feature abbreviations returned by `inventory` (`#1308`). */
  featureAbbreviations?: FeatureAbbreviations;
  /** Fixture entries for `lexiconEntry` (`#1751`). */
  lexiconEntries?: LexiconEntryItem[];
  /** Custom `lexiconEntry` handler for unit tests. */
  lexiconEntry?: (opts?: LexiconEntryOptions) => LexiconEntryOutcome | Result<LexiconEntryOutcome>;
  /** Fixture rows for `lexiconSearch` (`#1310`). */
  lexiconRows?: LexiconSearchRow[];
  /** Custom `lexiconSearch` handler for unit tests (`didYouMean`, `stopReason`, errors). */
  lexiconSearch?: (
    query: string,
    opts?: LexiconSearchOptions,
  ) => LexiconSearchOutcome | Result<LexiconSearchOutcome>;
  /** Fixture or handler for `templates` (`#1309`). */
  templates?:
    | TemplatesOutcome
    | Record<string, TemplatesOutcome>
    | ((pos?: string, opts?: TemplatesOptions) => TemplatesOutcome | Result<TemplatesOutcome>);
  /** Fixture or handler for `generate`. */
  generate?:
    | GenerateOutcome
    | ((req: GenerateRequest, opts?: RequestOptions) => GenerateOutcome | Result<GenerateOutcome>);
  /** What `ready.diagnostics` holds (import warnings with their codes). Absent: none. */
  diagnostics?: ReadyDiagnostic[];
  /** Leave `lexicon` out of the capabilities, as a PanGloss that predates the op. */
  noLexicon?: boolean;
  /** Leave `wordLists` out of the capabilities, as a PanGloss older than v0.45.0. */
  noWordLists?: boolean;
  /** Leave `textPolicy` out of the capabilities, as a PanGloss older than v0.48.0. */
  noTextPolicy?: boolean;
  /** Leave `classify` out of the capabilities, as a PanGloss older than v0.48.0. */
  noClassify?: boolean;
  /** Leave `documentStats` out of the capabilities, as a PanGloss older than v0.55.0. */
  noDocumentStats?: boolean;
  /** Session limits reported by `documentStats`; defaults to `{ maxBytes: 8 MiB, maxDocs: 8 }`. */
  documentStatsLimits?: DocumentStatsLimits;
  /**
   * What `classify` answers for a word instead of the bucket its `check` verdict maps to (a policy, other-language or
   * likely-typo answer the fake cannot work out). Keyed by the word as sent.
   */
  classified?: Record<string, ClassifyResult>;
  /**
   * The languages the fake's project holds, as `wordLists` accepts them (compared ASCII case-insensitively). Absent: any
   * language. A language not listed is `bad_request` with `reason: "language"`, as in PanGloss.
   */
  heldLanguages?: string[];
  /** The `grammarFingerprint` `lexicon` answers (default `sha256_fake`). */
  grammarFingerprint?: string;
  /** Stems whose entry `lexicon` reports inactive (the grammar no longer has the class), as PanGloss would. */
  inactiveStems?: string[];
  /** Leave the batch shape out of the capabilities, as a PanGloss that lists `stems` but answers one word only. */
  noStemsBatch?: boolean;
  /** Every proposed word answers `unavailable`, as a grammar with no lexical pattern entry does (tam, swh, sme). */
  stemsUnavailable?: boolean;
}

/** In-memory backend so views can be built before a real backend exists. */
export class FakeEngine implements PanGlossEngine {
  #loaded = false;
  #state: EngineState = { kind: "idle" };
  readonly #listeners = new Set<(s: EngineState) => void>();
  readonly #data: FakeEngineData;

  constructor(data: FakeEngineData) {
    this.#data = data;
  }

  get state(): EngineState {
    return this.#state;
  }

  onStateChange(listener: (state: EngineState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #set(state: EngineState): void {
    this.#state = state;
    for (const l of this.#listeners) l(state);
  }

  async loadProject(path: string): Promise<Result<void>> {
    if (path === "") return fail("bad_request", "empty project path");
    this.#loaded = true;
    this.#openDocs.clear();
    this.#set({
      kind: "ready",
      project: path,
      loadMs: 0,
      inputsStamp: this.#inputsStamp(),
      ...(this.#data.diagnostics?.length ? { diagnostics: this.#data.diagnostics } : {}),
      capabilities: [
        "parse",
        "check",
        ...(this.#data.screen === "no-screen" ? [] : ["screen"]),
        ...(this.#data.suggestions ? ["suggest"] : []),
        ...(this.#data.keyboards ? ["keyboardCostTable"] : []),
        ...(this.#data.stemClasses !== undefined || this.#data.featureAbbreviations !== undefined
          ? ["inventory"]
          : []),
        ...(this.#data.lexiconEntries !== undefined || this.#data.lexiconEntry !== undefined
          ? ["lexiconEntry"]
          : []),
        ...(this.#data.lexiconRows !== undefined || this.#data.lexiconSearch !== undefined
          ? ["lexiconSearch"]
          : []),
        ...(this.#data.templates !== undefined ? ["templates"] : []),
        ...(this.#data.generate !== undefined ? ["generate"] : []),
        ...(this.#data.noWordLists ? [] : ["wordLists"]),
        ...(this.#data.noTextPolicy ? [] : ["textPolicy"]),
        ...(this.#data.noClassify ? [] : ["classify"]),
        ...(this.#data.noDocumentStats ? [] : ["documentStats"]),
        ...(this.#data.noLexicon ? [] : ["lexiconSuppliedRoots"]),
        ...(this.#data.stems
          ? [
              "stems",
              ...(this.#data.noStemsBatch ? [] : [STEMS_BATCH_CAPABILITY]),
              ...(this.#data.noLexicon ? [] : ["lexicon"]),
            ]
          : []),
      ],
    });
    return { ok: true, value: undefined };
  }

  async analyze(word: string, opts: AnalyzeOptions = {}): Promise<Result<WordAnalysis>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    const exact = this.#data.analyses[word];
    const lower = word.toLowerCase();
    const useLower =
      exact === undefined && opts.casePolicy === "written-then-lower" && lower !== word;
    const known = exact ?? (useLower ? this.#data.analyses[lower] : undefined);
    const form =
      opts.casePolicy !== undefined
        ? useLower && known !== undefined
          ? ("lowercase" as const)
          : ("written" as const)
        : undefined;
    return {
      ok: true,
      value: known
        ? { ...known, ...(form !== undefined ? { form } : {}) }
        : {
            word,
            detail: opts.detail ?? "full",
            status: "no-parse",
            analyses: [],
            capped: false,
            guessed: false,
            workSteps: 0,
            elapsedMs: 0,
            ...(form !== undefined ? { form } : {}),
          },
    };
  }

  /** The recorded analyses' morph ids; a word with none recorded is a no-parse. */
  async readings(word: string, opts: ReadingsOptions = {}): Promise<Result<WordReadings>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    const exact = this.#data.analyses[word];
    const lower = word.toLowerCase();
    const useLower =
      exact === undefined && opts.casePolicy === "written-then-lower" && lower !== word;
    const known = exact ?? (useLower ? this.#data.analyses[lower] : undefined);
    const form =
      opts.casePolicy !== undefined
        ? useLower && known !== undefined
          ? ("lowercase" as const)
          : ("written" as const)
        : undefined;
    const readings = (known?.analyses ?? []).map((a) =>
      a.morphs.map((m) => ({
        form: m.formId,
        msa: m.msaId,
        ...(m.inflTypeId ? { inflType: m.inflTypeId } : {}),
      })),
    );
    return {
      ok: true,
      value: {
        word,
        status: known?.status ?? "no-parse",
        capped: known?.capped ?? false,
        readings,
        unavailable: 0,
        ...(form !== undefined ? { form } : {}),
      },
    };
  }

  /** `maybe` when a recorded analysis of the word uses a queried object, `no` when it has analyses that do not, else `undecided`. */
  async screen(
    objects: ScreenObject[],
    words: string[],
    opts: ScreenOptions = {},
  ): Promise<Result<ScreenResult>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    const rowFor = (w: string): { answer: "maybe" | "no" | "undecided"; reason?: string } => {
      const known = this.#data.analyses[w];
      if (!known) {
        return this.#data.known.includes(w)
          ? { answer: "undecided", reason: "fake.no-analysis" }
          : { answer: "no" };
      }
      const uses = known.analyses.some((a) =>
        a.morphs.some((m) => objects.some((o) => morphMatches(m, o))),
      );
      return { answer: uses ? "maybe" : "no" };
    };
    return {
      ok: true,
      value: {
        status:
          this.#data.screen === "refused"
            ? { state: "refused", code: "construct.phonology-rules", members: [] }
            : { state: "followed", members: [] },
        rows: words.map((wordform, index) => {
          const own = rowFor(wordform);
          if (opts.casePolicy === undefined) return { index, wordform, ...own };
          if (own.answer !== "no") return { index, wordform, ...own, form: "written" as const };
          if (opts.casePolicy === "written-then-lower") {
            const lower = wordform.toLowerCase();
            if (lower !== wordform) {
              const low = rowFor(lower);
              if (low.answer !== "no")
                return { index, wordform, ...low, form: "lowercase" as const };
            }
          }
          return { index, wordform, ...own };
        }),
      },
    };
  }

  async check(words: string[], opts: CheckOptions = {}): Promise<Result<CheckVerdict[]>> {
    const r = await this.checkStamped(words, opts);
    return r.ok ? { ok: true, value: r.value.verdicts } : r;
  }

  async checkStamped(words: string[], opts: CheckOptions = {}): Promise<Result<CheckReply>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    return {
      ok: true,
      value: {
        verdicts: words.map((w): CheckVerdict => {
          const listed = this.#listedVerdict(w);
          if (listed) return listed;
          const fix = this.#data.wrongScript?.[w];
          if (fix) return { status: "wrong-script", fix };
          return { status: this.#known(w) ? "accepted" : "misspelled" };
        }),
        inputsStamp: this.#inputsStamp(),
      },
    };
  }

  /** Every `classify` request: the words and the options sent (languages above all). */
  readonly classifyCalls: { words: string[]; languages: string[] | undefined }[] = [];

  async classify(words: string[], opts: ClassifyOptions = {}): Promise<Result<ClassifyOutcome>> {
    this.classifyCalls.push({ words: [...words], languages: opts.languages });
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (this.#data.noClassify) return fail("unsupported_op", "this fake has no classify");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    if (words.some((w) => w === "")) return fail("bad_request", "classify takes non-empty words");
    const r = await this.checkStamped(words, opts);
    if (!r.ok) return r;
    // The fake's own reading of a `check` status; a test that needs more says it in `classified`.
    const bucketOf: Record<CheckStatus, ClassifyBucket> = {
      accepted: "accepted",
      ignored: "ignored",
      misspelled: "unknown",
      incomplete: "incomplete",
      "unknown-language": "unknown",
      mixed: "mixed-script",
      "wrong-script": "wrong-script",
      "other-script": "other-script",
      skipped: "unknown",
    };
    return {
      ok: true,
      value: {
        results: words.map((w, i): ClassifyResult => {
          const v = r.value.verdicts[i] as CheckVerdict;
          return (
            this.#data.classified?.[w] ?? {
              bucket: bucketOf[v.status],
              ...(v.source ? { source: v.source } : {}),
              ...(v.language ? { language: v.language } : {}),
            }
          );
        }),
        complete: true,
        inputsStamp: this.#inputsStamp(),
      },
    };
  }

  #inputsStamp(): string {
    const gone = new Set(this.#data.inactiveStems ?? []);
    const activeEntries = (this.#lexicon?.entries ?? [])
      .filter((e) => !gone.has(e.stem))
      .map((e) => ({ id: e.id, stem: e.stem, signatures: e.signatures }));
    const lists = [...this.#lists.values()]
      .map((l) => formatWordListsToml(l.language, l.accepted, l.ignored))
      .sort();
    return createHash("sha256")
      .update(
        JSON.stringify({
          known: this.#data.known,
          wrongScript: this.#data.wrongScript ?? null,
          stems: this.#data.stems ?? null,
          inactiveStems: this.#data.inactiveStems ?? null,
          activeEntries,
          ...(lists.length > 0 ? { lists } : {}),
          ...(this.#policy ? { policy: this.#policy } : {}),
        }),
      )
      .digest("hex");
  }

  /** Lists last sent through `wordLists`, by language (lowercase). */
  readonly #lists = new Map<string, WordLists>();
  /** Every `wordLists` request, so a test can see what was sent and in what order. */
  readonly wordListsCalls: WordListsRequest[] = [];

  /** A listed word is `ignored` (silence) or `accepted` (both with `source: "wordlist"`); written, then lower case. */
  #listedVerdict(word: string): CheckVerdict | undefined {
    const forms = [word, word.toLowerCase()].map((f) => f.normalize("NFD"));
    for (const kind of ["ignored", "accepted"] as const)
      for (const l of this.#lists.values())
        if (forms.some((f) => l[kind].includes(f))) return { status: kind, source: "wordlist" };
    return undefined;
  }

  /** The document taken for each language (lowercase). */
  readonly #documents = new Map<string, string>();

  acceptedWordList(language: string): string | undefined {
    return this.#loaded ? this.#documents.get(language.toLowerCase()) : undefined;
  }

  async wordLists(
    request: WordListsRequest,
    opts: RequestOptions = {},
  ): Promise<Result<WordListsReport>> {
    this.wordListsCalls.push(request);
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    if (this.#data.noWordLists) return fail("unsupported_op", "this fake has no wordLists");
    if (request.mode === "patch") {
      if (request.document !== undefined && request.path !== undefined)
        return fail("bad_request", "wordLists patch takes at most one of document and path");
      try {
        const text =
          request.document !== undefined
            ? request.document
            : request.path !== undefined
              ? readFileSync(request.path, "utf8")
              : undefined;
        const patched = fakePatchWordLists(text, request.language, request.edits);
        return {
          ok: true,
          value: {
            language: patched.lists.language,
            sourceSha256: createHash("sha256").update(patched.canonical).digest("hex"),
            accepted: patched.lists.accepted.length,
            ignored: patched.lists.ignored.length,
            changed: false,
            documentChanged: patched.documentChanged,
            patchedDocument: patched.patchedDocument,
            inputsStamp: this.#inputsStamp(),
          },
        };
      } catch (e) {
        if (e instanceof WordListsError) {
          return {
            ok: false,
            error: {
              code: "bad_request",
              message: e.message,
              ...(e.line !== undefined ? { line: e.line } : {}),
              ...(e.column !== undefined ? { column: e.column } : {}),
            },
          };
        }
        return fail("bad_request", `word lists: unreadable (${String(e)})`);
      }
    }
    let lists: WordLists;
    try {
      const text = "document" in request ? request.document : readFileSync(request.path, "utf8");
      lists = parseWordListsToml(text);
    } catch (e) {
      if (e instanceof WordListsError) {
        return {
          ok: false,
          error: {
            code: "bad_request",
            message: e.message,
            ...(e.line !== undefined ? { line: e.line } : {}),
            ...(e.column !== undefined ? { column: e.column } : {}),
          },
        };
      }
      return fail("bad_request", `word lists: unreadable (${String(e)})`);
    }
    const key = lists.language.toLowerCase();
    const held = this.#data.heldLanguages;
    if (held && !held.some((h) => h.toLowerCase() === key))
      return {
        ok: false,
        error: {
          code: "bad_request",
          message: `no spelling source holds the language ${JSON.stringify(lists.language)}`,
          language: lists.language,
          reason: "language",
        },
      };
    const before = this.#lists.get(key);
    const canonical = formatWordListsToml(lists.language, lists.accepted, lists.ignored);
    const changed =
      before === undefined
        ? lists.accepted.length + lists.ignored.length > 0
        : formatWordListsToml(before.language, before.accepted, before.ignored) !== canonical;
    if (lists.accepted.length + lists.ignored.length === 0) this.#lists.delete(key);
    else this.#lists.set(key, lists);
    if ("document" in request) this.#documents.set(key, request.document);
    const inputsStamp = this.#inputsStamp();
    if (this.#state.kind === "ready" && inputsStamp !== this.#state.inputsStamp)
      this.#set({ ...this.#state, inputsStamp });
    return {
      ok: true,
      value: {
        language: lists.language,
        sourceSha256: createHash("sha256").update(canonical).digest("hex"),
        accepted: lists.accepted.length,
        ignored: lists.ignored.length,
        changed,
        inputsStamp,
      },
    };
  }

  patchWordLists(
    request: WordListsPatchRequest,
    opts: RequestOptions = {},
  ): Promise<Result<WordListsReport>> {
    return this.wordLists({ ...request, mode: "patch" }, opts);
  }

  /** The workspace layer last `set` through `textPolicy` (undefined: none, or cleared). */
  #policy: { language?: string; rules: Record<string, boolean | number> } | undefined;
  /** Every `textPolicy` request, so a test can see what was sent and in what order. */
  readonly textPolicyCalls: TextPolicyRequest[] = [];

  /**
   * Holds one `pangloss-text-policy/v1` workspace layer, as PanGloss does: `[non_word_rules]` and `language` only (the rest
   * of a document is read as PanGloss would and ignored here), and no rule is applied by `check`: what a rule matches is PanGloss's.
   */
  async textPolicy(
    request: TextPolicyRequest,
    opts: RequestOptions = {},
  ): Promise<Result<TextPolicyOutcome>> {
    this.textPolicyCalls.push(request);
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    if (this.#data.noTextPolicy) return fail("unsupported_op", "this fake has no textPolicy");
    if (request.mode === "patch") {
      if (request.document !== undefined && request.path !== undefined)
        return fail("bad_request", "textPolicy patch takes at most one of document and path");
      try {
        const text =
          request.document !== undefined
            ? request.document
            : request.path !== undefined
              ? readFileSync(request.path, "utf8")
              : undefined;
        const patched = fakePatchTextPolicy(text, request.language, request.edits);
        const inputsStamp = this.#inputsStamp();
        const base = this.#policyOutcome(false, inputsStamp);
        return {
          ok: true,
          value: {
            ...base,
            changed: false,
            documentChanged: patched.documentChanged,
            removed: patched.removed,
            ...(patched.patchedDocument !== undefined
              ? { patchedDocument: patched.patchedDocument }
              : {}),
          },
        };
      } catch (e) {
        if (e instanceof TextPolicyError) {
          return {
            ok: false,
            error: {
              code: "bad_request",
              message: e.message,
              ...(e.line !== undefined ? { line: e.line } : {}),
              ...(e.column !== undefined ? { column: e.column } : {}),
            },
          };
        }
        return fail("bad_request", `text policy: unreadable (${String(e)})`);
      }
    }
    const given = request as { mode?: string; document?: string; path?: string };
    const mode =
      given.mode ?? (given.document !== undefined || given.path !== undefined ? "set" : "get");
    let changed = false;
    if (mode === "clear") {
      changed = this.#policy !== undefined;
      this.#policy = undefined;
    } else if (mode === "set") {
      if ((given.document === undefined) === (given.path === undefined))
        return fail("bad_request", "textPolicy set takes exactly one of document and path");
      try {
        const text = given.document ?? readFileSync(given.path as string, "utf8");
        const delta = parseTextPolicyDelta(text);
        const held = this.#data.heldLanguages;
        if (
          delta.language !== undefined &&
          held &&
          !held.some((h) => h.toLowerCase() === delta.language?.toLowerCase())
        )
          return {
            ok: false,
            error: {
              code: "bad_request",
              message: `the text policy is for ${JSON.stringify(delta.language)}, not this session's language`,
              language: delta.language,
              reason: "language",
            },
          };
        const rules: Record<string, boolean | number> = { ...delta.nonWordRules };
        if (delta.allCapsMinLen !== undefined) rules.allCapsMinLen = delta.allCapsMinLen;
        const next = {
          ...(delta.language !== undefined ? { language: delta.language } : {}),
          rules,
        };
        changed = JSON.stringify(next) !== JSON.stringify(this.#policy);
        this.#policy = next;
      } catch (e) {
        if (e instanceof TextPolicyError) {
          return {
            ok: false,
            error: {
              code: "bad_request",
              message: e.message,
              ...(e.line !== undefined ? { line: e.line } : {}),
              ...(e.column !== undefined ? { column: e.column } : {}),
            },
          };
        }
        return fail("bad_request", `text policy: unreadable (${String(e)})`);
      }
    }
    const inputsStamp = this.#inputsStamp();
    if (this.#state.kind === "ready" && inputsStamp !== this.#state.inputsStamp)
      this.#set({ ...this.#state, inputsStamp });
    return { ok: true, value: this.#policyOutcome(changed, inputsStamp) };
  }

  patchTextPolicy(
    request: TextPolicyPatchRequest,
    opts: RequestOptions = {},
  ): Promise<Result<TextPolicyOutcome>> {
    return this.textPolicy({ ...request, mode: "patch" }, opts);
  }

  #policyOutcome(changed: boolean, inputsStamp: string): TextPolicyOutcome {
    const set = this.#policy?.rules ?? {};
    const rules: Record<string, boolean | number> = {};
    const origin: Record<string, "default" | "workspace"> = {};
    for (const key of NON_WORD_RULE_KEYS) {
      rules[key] = (set[key] as boolean | undefined) ?? false;
      origin[key] = key in set ? "workspace" : "default";
    }
    rules.allCapsMinLen = (set.allCapsMinLen as number | undefined) ?? 2;
    origin.allCapsMinLen = "allCapsMinLen" in set ? "workspace" : "default";
    const language = this.#policy?.language;
    return {
      changed,
      hasPgpackBaseline: false,
      hasWorkspaceOverride: this.#policy !== undefined,
      inputsStamp,
      sourceSha256: createHash("sha256")
        .update(JSON.stringify([language, Object.keys(rules).map((k) => [policyKey(k), rules[k]])]))
        .digest("hex"),
      policy: {
        format: "pangloss-text-policy/v1",
        ...(language !== undefined ? { language } : {}),
        contactLanguages: { ordered: [] },
        nonWordRules: rules as unknown as NonWordRules,
        normalization: { casePolicy: "preserve", equivalences: [], unicode: "nfc" },
        pack: {},
        segmentation: { joiners: [], strippableEdgeChars: [] },
      },
      provenance: {
        language: language !== undefined ? "workspace" : "default",
        nonWordRules: origin as unknown as NonWordRulesProvenance,
        contactLanguages: { ordered: "default" },
        normalization: {
          caseLocale: "default",
          casePolicy: "default",
          equivalences: "default",
          unicode: "default",
        },
        pack: { sha256: "default", url: "default" },
        segmentation: { joiners: "default", strippableEdgeChars: "default" },
      },
    };
  }

  /** Known to the grammar, or explained by an entry of the lexicon last sent through `lexicon`. */
  #known(word: string): boolean {
    if (this.#data.known.includes(word)) return true;
    const doc = this.#lexicon;
    const gone = this.#data.inactiveStems ?? [];
    return (this.#data.stems?.[word] ?? []).some((c) =>
      doc?.entries.some(
        (e) =>
          e.stem === c.stem &&
          c.classes.some((k) => e.signatures.includes(k.id)) &&
          !gone.includes(e.stem),
      ),
    );
  }

  #lexicon: LexiconDocument | undefined;
  /** The `stems` requests so far: the words, limit, and grouping options of each. */
  readonly stemsCalls: {
    words: string[];
    limit: number | undefined;
    groupByStem?: boolean | undefined;
    wordCounts?: Record<string, number> | undefined;
  }[] = [];
  /** How many `lexicon` documents were sent. */
  lexiconCalls = 0;

  async stems(words: string[], opts: StemsOptions = {}): Promise<Result<StemsOutcome>> {
    this.stemsCalls.push({
      words: [...words],
      limit: opts.limit,
      ...(opts.groupByStem !== undefined ? { groupByStem: opts.groupByStem } : {}),
      ...(opts.wordCounts !== undefined ? { wordCounts: { ...opts.wordCounts } } : {}),
    });
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    const table = this.#data.stems;
    if (!table || this.#data.noStemsBatch)
      return fail("unsupported_op", "this fake has no stems batch");
    if (words.length > STEMS_MAX_WORDS) return fail("bad_request", "too many words");
    // A deadline always reports the first word: with a cap of 0 it comes back stopped and empty.
    const cap = this.#data.stemsPerCall ?? words.length;
    const stopped = cap < words.length;
    const done = words.slice(0, Math.max(1, cap));
    const results = done.map((word, i) => {
      const found = (table[word] ?? []).slice(0, opts.limit).map(withInfo);
      const cut = cap === 0 && i === 0;
      return {
        word,
        status: this.#data.stemsUnavailable
          ? ("unavailable" as const)
          : found.length > 0
            ? ("choices" as const)
            : ("none" as const),
        choices: cut || this.#data.stemsUnavailable ? [] : found,
        complete: !cut,
        ...(cut ? { stopReason: "deadline" } : {}),
      };
    });
    let candidates: StemCandidate[] | undefined;
    if (opts.groupByStem) {
      const grouped = new Map<
        string,
        {
          stem: string;
          classes: Map<string, ClassSignature>;
          info: Record<string, StemChoice["info"][string]>;
          properNoun: Set<string>;
          words: Map<
            string,
            {
              word: string;
              count: number;
              parse: StemChoice["parse"];
              morphemeInfo?: StemChoice["morphemeInfo"];
            }
          >;
        }
      >();
      for (const r of results) {
        const w = r.word.normalize("NFC");
        const count = opts.wordCounts?.[r.word] ?? opts.wordCounts?.[w] ?? 1;
        for (const c of r.choices) {
          const stem = c.stem.normalize("NFC");
          let g = grouped.get(stem);
          if (!g) {
            g = { stem, classes: new Map(), info: {}, properNoun: new Set(), words: new Map() };
            grouped.set(stem, g);
          }
          for (const cls of c.classes) {
            if (!g.classes.has(cls.id)) g.classes.set(cls.id, cls);
            if (c.info[cls.id]) g.info[cls.id] = c.info[cls.id] as StemChoice["info"][string];
          }
          for (const id of c.properNoun ?? []) g.properNoun.add(id);
          if (!g.words.has(w)) {
            g.words.set(w, {
              word: w,
              count,
              parse: c.parse,
              ...(c.morphemeInfo !== undefined ? { morphemeInfo: c.morphemeInfo } : {}),
            });
          }
        }
      }
      candidates = [...grouped.values()]
        .map((g) => {
          const wordList = [...g.words.values()].sort(
            (a, b) => b.count - a.count || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0),
          );
          return {
            stem: g.stem,
            wordCount: wordList.length,
            tokens: wordList.reduce((acc, w) => acc + w.count, 0),
            classes: [...g.classes.values()],
            info: g.info,
            ...(g.properNoun.size > 0 ? { properNoun: [...g.properNoun] } : {}),
            words: wordList,
          };
        })
        .sort(
          (a, b) =>
            b.wordCount - a.wordCount ||
            b.tokens - a.tokens ||
            (a.stem < b.stem ? -1 : a.stem > b.stem ? 1 : 0),
        );
    }
    return {
      ok: true,
      value: {
        results,
        complete: !stopped,
        ...(stopped ? { stopReason: "deadline" } : {}),
        ...(candidates !== undefined ? { candidates } : {}),
      },
    };
  }

  /** The preview requests so far. */
  readonly previewCalls: { word: string; stem: string; classId: string }[] = [];

  async stemPreview(
    word: string,
    stem: string,
    cls: ClassSignature,
    opts: RequestOptions = {},
  ): Promise<Result<StemPreview>> {
    this.previewCalls.push({ word, stem, classId: cls.id });
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    const table = this.#data.stems;
    if (!table) return fail("unsupported_op", "this fake has no stems");
    const match = (table[word] ?? []).find(
      (c) => c.stem === stem && c.classes.some((k) => k.id === cls.id),
    );
    const parses = this.#data.previewParses
      ? this.#data.previewParses(word, stem, cls.id)
      : match !== undefined;
    if (!parses) return { ok: true, value: { parses: false } };
    const parse = match?.parse ?? { morphemes: [stem], rootIndex: 0 };
    return {
      ok: true,
      value: {
        parses: true,
        parse,
        ...(match?.morphemeInfo !== undefined ? { morphemeInfo: match.morphemeInfo } : {}),
      },
    };
  }

  /** How many `inventory` requests were answered. */
  inventoryCalls = 0;

  async inventory(opts: RequestOptions = {}): Promise<Result<InventoryOutcome>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    const table = this.#data.stemClasses;
    const abbrs = this.#data.featureAbbreviations;
    if (table === undefined && abbrs === undefined)
      return fail("unsupported_op", "this fake has no stemClasses");
    this.inventoryCalls++;
    return {
      ok: true,
      value: {
        complete: true,
        ...(table !== undefined && table !== "none" ? { stemClasses: table } : {}),
        ...(abbrs !== undefined ? { featureAbbreviations: abbrs } : {}),
      },
    };
  }

  /** Every `lexiconSuppliedRoots` call made on this fake. */
  readonly lexiconSuppliedRootsCalls: LexiconSuppliedRootsOptions[] = [];

  async lexiconSuppliedRoots(
    opts: LexiconSuppliedRootsOptions = {},
  ): Promise<Result<LexiconSuppliedRootsOutcome>> {
    this.lexiconSuppliedRootsCalls.push(opts);
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    if (this.#data.noLexicon) {
      return fail("unsupported_op", "this fake has no lexiconSuppliedRoots");
    }
    const inactive = new Set(this.#data.inactiveStems ?? []);
    const doc = this.#lexicon;
    if (!doc) return { ok: true, value: { complete: true, ids: [] } };
    const sigById = new Map(doc.signatures.map((s) => [s.id, s]));
    const wantClass = opts.class?.normalize("NFC").toLowerCase();
    const wantGloss = opts.gloss?.normalize("NFC").toLowerCase();
    const ids = doc.entries
      .filter((e) => e.state === "active")
      .filter((e) => !inactive.has(e.stem) && !inactive.has(e.id))
      .filter((e) => {
        if (wantGloss !== undefined && e.gloss.normalize("NFC").toLowerCase() !== wantGloss)
          return false;
        if (wantClass !== undefined) {
          const matchesClass = e.signatures.some((sid) => {
            const pos = sigById.get(sid)?.pos;
            if (!pos) return false;
            return (
              pos.id.normalize("NFC").toLowerCase() === wantClass ||
              pos.label.normalize("NFC").toLowerCase() === wantClass
            );
          });
          if (!matchesClass) return false;
        }
        return true;
      })
      .map((e) => e.id);
    return {
      ok: true,
      value: { complete: true, ids: [...new Set(ids)].sort() },
    };
  }

  /** Every `lexiconEntry` call made on this fake. */
  readonly lexiconEntryCalls: LexiconEntryOptions[] = [];

  async lexiconEntry(opts: LexiconEntryOptions = {}): Promise<Result<LexiconEntryOutcome>> {
    this.lexiconEntryCalls.push(opts);
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    if (this.#data.lexiconEntry) {
      const res = this.#data.lexiconEntry(opts);
      return "ok" in res ? res : { ok: true, value: res };
    }
    if (this.#data.lexiconEntries === undefined) {
      return fail("unsupported_op", "this fake has no lexiconEntry");
    }
    const wantEntries = opts.entryIds ?? [];
    const wantSenses = opts.senseIds ?? [];
    const wantMsas = opts.msaIds ?? [];
    const matched = new Map<string, LexiconEntryItem>();
    const missingIds: string[] = [];
    const filterWs = (rec: Record<string, string>) => {
      if (!opts.glossWs) return rec;
      const key = opts.glossWs;
      return key in rec ? { [key]: rec[key] as string } : {};
    };
    const project = (e: LexiconEntryItem): LexiconEntryItem =>
      opts.glossWs
        ? {
            ...e,
            senses: e.senses.map((s) => ({
              ...s,
              gloss: filterWs(s.gloss),
              ...(s.definition !== undefined ? { definition: filterWs(s.definition) } : {}),
            })),
          }
        : e;
    for (const id of wantEntries) {
      const needle = id.toLowerCase();
      const hit = this.#data.lexiconEntries.find((e) => e.id.toLowerCase() === needle);
      if (hit) matched.set(hit.id, project(hit));
      else missingIds.push(id);
    }
    for (const id of wantSenses) {
      const needle = id.toLowerCase();
      const hit = this.#data.lexiconEntries.find((e) =>
        e.senses.some((s) => s.id.toLowerCase() === needle),
      );
      if (hit) matched.set(hit.id, project(hit));
      else missingIds.push(id);
    }
    for (const id of wantMsas) {
      const needle = id.toLowerCase();
      const hit = this.#data.lexiconEntries.find((e) =>
        e.msas.some((m) => m.id.toLowerCase() === needle),
      );
      if (hit) matched.set(hit.id, project(hit));
      else missingIds.push(id);
    }
    return {
      ok: true,
      value: {
        entries: [...matched.values()],
        ...(missingIds.length > 0 ? { missingIds } : {}),
      },
    };
  }

  /** Every `lexiconSearch` call made on this fake. */
  readonly lexiconSearchCalls: { query: string; opts: LexiconSearchOptions }[] = [];

  async lexiconSearch(
    query: string,
    opts: LexiconSearchOptions = {},
  ): Promise<Result<LexiconSearchOutcome>> {
    this.lexiconSearchCalls.push({ query, opts });
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    if (opts.category === "") return fail("bad_request", "lexiconSearch category cannot be empty");
    if (opts.slot === "") return fail("bad_request", "lexiconSearch slot cannot be empty");
    if (this.#data.lexiconSearch) {
      const res = this.#data.lexiconSearch(query, opts);
      return "ok" in res ? res : { ok: true, value: res };
    }
    if (this.#data.lexiconRows === undefined) {
      return fail("unsupported_op", "this fake has no lexiconSearch");
    }
    const inactive = new Set(this.#data.inactiveStems ?? []);
    const allRows: LexiconSearchRow[] = [
      ...this.#data.lexiconRows,
      ...(this.#lexicon?.entries
        .filter((e) => !inactive.has(e.id))
        .map((e) => ({
          entryGuid: e.id,
          kind: "root" as const,
          form: e.stem,
          ...(e.gloss ? { gloss: e.gloss } : {}),
          matchedField: "form" as const,
          matchedSpans: [],
          score: 0,
        })) ?? []),
    ];
    const q = query.trim();
    const norm = (s: string) => (opts.matchCase ? s : s.toLowerCase());
    const nq = norm(q);
    const matchedQuery = allRows.filter((row) => {
      if (nq === "") return true;
      const fields = [
        row.form,
        row.citationForm ?? "",
        row.gloss ?? "",
        ...(row.allomorphs ?? []),
        ...(row.features ?? []),
      ];
      return fields.some((f) => {
        const nf = norm(f);
        return opts.wholeWord ? nf.split(/\s+/).some((tok) => tok === nq) : nf.includes(nq);
      });
    });
    const entrySet = opts.entryGuids
      ? new Set(opts.entryGuids.map((g) => g.toLowerCase()))
      : undefined;
    const senseSet = opts.senseGuids
      ? new Set(opts.senseGuids.map((g) => g.toLowerCase()))
      : undefined;
    const msaSet = opts.msaGuids ? new Set(opts.msaGuids.map((g) => g.toLowerCase())) : undefined;
    // Live v0.52.0 applies GUID scope before computing cross-filter facet counts.
    const guidMatched = matchedQuery.filter((r) => {
      if (entrySet && (!r.entryGuid || !entrySet.has(r.entryGuid.toLowerCase()))) return false;
      if (senseSet && (!r.senseGuid || !senseSet.has(r.senseGuid.toLowerCase()))) return false;
      if (msaSet && (!r.msaGuid || !msaSet.has(r.msaGuid.toLowerCase()))) return false;
      return true;
    });
    const counts: LexiconFacetCounts = { kind: {}, category: {}, slot: {} };
    for (const r of guidMatched) {
      counts.kind[r.kind] = (counts.kind[r.kind] ?? 0) + 1;
      if (r.category) counts.category[r.category] = (counts.category[r.category] ?? 0) + 1;
      if (r.slot) counts.slot[r.slot] = (counts.slot[r.slot] ?? 0) + 1;
    }
    const filtered = guidMatched.filter((r) => {
      if (opts.kind && r.kind !== opts.kind) return false;
      if (opts.category && r.category?.toLowerCase() !== opts.category.toLowerCase()) return false;
      if (opts.slot && r.slot?.toLowerCase() !== opts.slot.toLowerCase()) return false;
      return true;
    });
    const projectRow = (r: LexiconSearchRow): LexiconSearchRow => {
      if (!opts.glossWs || !r.glosses) return r;
      const ws = opts.glossWs;
      const { gloss: _old, ...rest } = r;
      return {
        ...rest,
        glossWs: ws,
        ...(ws in r.glosses ? { gloss: r.glosses[ws] as string } : {}),
      };
    };
    const limit = opts.limit ?? 50;
    return {
      ok: true,
      value: {
        rows: filtered.slice(0, limit).map(projectRow),
        totalMatched: filtered.length,
        didYouMean: null,
        counts,
      },
    };
  }

  /** How many `templates` calls reached this fake. */
  templatesCalls: (string | undefined)[] = [];

  async templates(pos?: string, opts: TemplatesOptions = {}): Promise<Result<TemplatesOutcome>> {
    this.templatesCalls.push(pos);
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "templates cancelled");
    if (pos === "") return fail("bad_request", "templates pos cannot be empty");
    const t = this.#data.templates;
    if (t === undefined) return fail("unsupported_op", "this fake has no templates");
    if (typeof t === "function") {
      const res = t(pos, opts);
      return "ok" in res ? res : { ok: true, value: res };
    }
    if ("templates" in t && Array.isArray(t.templates)) {
      return { ok: true, value: t as TemplatesOutcome };
    }
    const map = t as Record<string, TemplatesOutcome>;
    const found = pos !== undefined ? map[pos] : map[""];
    if (!found) return fail("bad_request", `unknown pos ${pos}`);
    return { ok: true, value: found };
  }

  /** Every `generate` request sent to this fake. */
  readonly generateCalls: GenerateRequest[] = [];

  async generate(
    req: GenerateRequest,
    opts: RequestOptions = {},
  ): Promise<Result<GenerateOutcome>> {
    this.generateCalls.push(req);
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    const effective = opts.signal ?? req.signal;
    if (effective?.aborted) return fail("cancelled", "generate cancelled");
    if (req.attestedWords !== undefined && req.attestedWordsFile !== undefined) {
      return fail(
        "bad_request",
        "generate takes at most one of attestedWords and attestedWordsFile",
      );
    }
    const g = this.#data.generate;
    if (g === undefined) return fail("unsupported_op", "this fake has no generate");
    if (typeof g === "function") {
      const res = g(req, opts);
      return "ok" in res ? res : { ok: true, value: res };
    }
    return { ok: true, value: g };
  }

  async lexicon(doc: LexiconDocument, opts: RequestOptions = {}): Promise<Result<LexiconReport>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    if (!this.#data.stems) return fail("unsupported_op", "this fake has no lexicon");
    this.lexiconCalls++;
    this.#lexicon = doc;
    const inputsStamp = this.#inputsStamp();
    if (this.#state.kind === "ready" && inputsStamp !== this.#state.inputsStamp) {
      this.#set({ ...this.#state, inputsStamp });
    }
    const gone = new Set(this.#data.inactiveStems ?? []);
    const inactive = doc.entries
      .filter((e) => gone.has(e.stem))
      .map((e) => ({
        id: e.id,
        stem: e.stem,
        diagnostics: e.signatures.map((s) => `missingSignature:${s}`),
      }));
    return {
      ok: true,
      value: {
        revision: `rev_${this.lexiconCalls}`,
        changed: true,
        exactMatch: true,
        compatibleMigration: false,
        inactiveEntries: inactive.map((i) => i.id),
        supersededEntries: [],
        grammarFingerprint: this.#data.grammarFingerprint ?? "sha256_fake",
        inputsStamp,
        entryCount: doc.entries.length,
        inactive,
        truncated: false,
      },
    };
  }

  /** Every `keyboardCostTable` request, so a test can see what was sent. */
  readonly keyboardCalls: KeyboardCostTableRequest[] = [];

  async keyboardCostTable(
    request: KeyboardCostTableRequest,
    opts: RequestOptions = {},
  ): Promise<Result<KeyboardCostTable>> {
    this.keyboardCalls.push(request);
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    const kb = this.#data.keyboards;
    if (!kb) return fail("unsupported_op", "this fake has no keyboardCostTable");
    const table = (source: string): CostTable => ({
      schema: "pangloss.costTable",
      schemaVersion: 1,
      id: `${source}@fake`,
      version: "fake",
      source,
      defaultCosts: { sub: 1, ins: 1, del: 1, trans: 1 },
      sub: { a: { s: 0.5 } },
      ins: {},
      del: {},
      trans: {},
    });
    if ("kmx" in request) {
      const id = `keyman:${request.keyboardId}`;
      return {
        ok: true,
        value: {
          costTable: table(`${id}@${request.keyboardVersion}`),
          layout: id,
          layoutName: id,
          chosenBy: "kmx",
          uncertain: false,
          kmx: {
            keysRecovered: 20,
            keysNotRecovered: 0,
            layersRecovered: ["base", "shift"],
            layersNotRecovered: ["altgr", "altgr-shift"],
            deadkeyRules: 0,
            contextRules: 0,
            otherSkippedRules: 0,
            notes: [],
            ...this.#data.kmxRecovery,
          },
        },
      };
    }
    let hit: FakeKeyboard | undefined;
    let uncertain = false;
    if ("layout" in request) {
      hit = kb.find((k) => k.layout === request.layout);
    } else {
      const parts = request.language.toLowerCase().split("-");
      for (let n = parts.length; n >= 1 && !hit; n--) {
        const tag = parts.slice(0, n).join("-");
        hit = kb.find((k) => k.languages?.some((l) => l.toLowerCase() === tag));
      }
      uncertain = hit?.uncertain === true;
    }
    if (!hit)
      return fail(
        "unknown_keyboard",
        "layout" in request
          ? `no keyboard layout ${request.layout}`
          : `no keyboard layout is mapped for ${request.language}`,
      );
    return {
      ok: true,
      value: {
        costTable: table(`cldr:${hit.layout}`),
        layout: hit.layout,
        layoutName: hit.layoutName,
        chosenBy: "layout" in request ? "layout" : "language",
        uncertain,
      },
    };
  }

  /** Every `documentStats` request sent to this fake. */
  readonly documentStatsCalls: DocumentStatsRequest[] = [];
  /** Every `documentId` passed to `suggest` (undefined when omitted). */
  readonly suggestDocumentIds: (string | undefined)[] = [];
  /** Currently open `documentStats` documents (`documentId -> text`). */
  readonly #openDocs = new Map<string, string>();

  async documentStats(
    request: DocumentStatsRequest,
    opts: RequestOptions = {},
  ): Promise<Result<DocumentStatsOutcome>> {
    this.documentStatsCalls.push(request);
    const effective = opts.signal ?? request.signal;
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (effective?.aborted) return fail("cancelled", "documentStats cancelled");
    if (this.#data.noDocumentStats) {
      return fail("unsupported_op", "this fake has no documentStats");
    }
    const idBytes = Buffer.byteLength(request.documentId, "utf8");
    if (request.documentId === "" || idBytes > DOCUMENT_STATS_MAX_ID_BYTES) {
      return fail(
        "bad_request",
        `documentStats documentId must be 1..${DOCUMENT_STATS_MAX_ID_BYTES} UTF-8 bytes`,
      );
    }
    if (request.close && (request.edits !== undefined || request.replace !== undefined)) {
      return fail("bad_request", "documentStats close is exclusive with edits and replace");
    }
    if (request.close && (request.include !== undefined || request.maxChecks !== undefined)) {
      return fail("bad_request", "documentStats close is exclusive with include and maxChecks");
    }
    if (request.edits !== undefined && request.replace !== undefined) {
      return fail("bad_request", "documentStats edits and replace are exclusive");
    }
    if (request.language !== undefined && request.grammarId !== undefined) {
      return fail("bad_request", "documentStats language and grammarId are exclusive");
    }
    if (
      request.maxChecks !== undefined &&
      (!Number.isInteger(request.maxChecks) || request.maxChecks < 0 || request.maxChecks > 4096)
    ) {
      return fail("bad_request", "documentStats maxChecks must be an integer in 0..4096");
    }
    const limits = this.#data.documentStatsLimits ?? {
      maxBytes: 8 * 1024 * 1024,
      maxDocs: 8,
    };
    const usedBytesOf = () => {
      let total = 0;
      for (const text of this.#openDocs.values()) total += Buffer.byteLength(text, "utf8");
      return total;
    };
    if (request.close) {
      this.#openDocs.delete(request.documentId);
      return {
        ok: true,
        value: {
          documentId: request.documentId,
          open: false,
          openDocs: this.#openDocs.size,
          usedBytes: usedBytesOf(),
          limits,
        },
      };
    }
    if (request.replace === undefined && request.edits === undefined) {
      if (!this.#openDocs.has(request.documentId)) {
        return fail("bad_request", `documentStats requires replace, edits, or close`);
      }
    } else {
      const existing = this.#openDocs.get(request.documentId);
      const isNew = existing === undefined;
      if (isNew && this.#openDocs.size >= limits.maxDocs) {
        return {
          ok: false,
          error: {
            code: "bad_request",
            reason: "documents_full",
            message: `documentStats: cannot open document: ${this.#openDocs.size}/${limits.maxDocs} documents open`,
          },
        };
      }
      const nextText =
        request.replace !== undefined
          ? request.replace
          : (request.edits ?? []).reduce((acc, e) => `${acc}${e.added}`, existing ?? "");
      const delta =
        Buffer.byteLength(nextText, "utf8") -
        (existing !== undefined ? Buffer.byteLength(existing, "utf8") : 0);
      if (usedBytesOf() + delta > limits.maxBytes) {
        return fail("request_too_large", `documentStats exceeds ${limits.maxBytes} bytes`);
      }
      this.#openDocs.set(request.documentId, nextText);
    }
    const text = this.#openDocs.get(request.documentId) ?? "";
    const words = text.split(/\s+/).filter(Boolean);
    const types = new Set(words).size;
    return {
      ok: true,
      value: {
        documentId: request.documentId,
        open: true,
        openDocs: this.#openDocs.size,
        usedBytes: usedBytesOf(),
        limits,
        coverage: {
          checkedTypes: request.maxChecks === 0 ? 0 : types,
          incompleteTypes: 0,
          pendingTypes: request.maxChecks === 0 ? types : 0,
          ...(request.maxChecks === 0 && types > 0 ? { reason: "pending" as const } : {}),
          revision: "rev_0",
          state: request.maxChecks === 0 && types > 0 ? "partial" : "complete",
          tokens: words.length,
          types,
          uncountedTypes: 0,
          unparsedTypes: 0,
        },
        totals: {
          incompleteTypes: 0,
          parsedTypes: request.maxChecks === 0 ? 0 : types,
          tokens: words.length,
          types,
          unparsedTypes: 0,
        },
      },
    };
  }

  /** The options of every `suggest` call, so a test can see what was sent. */
  readonly suggestCalls: SuggestOptions[] = [];

  async suggest(word: string, opts: SuggestOptions = {}): Promise<Result<SuggestOutcome>> {
    this.suggestCalls.push(opts);
    this.suggestDocumentIds.push(opts.documentId);
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    const table = this.#data.suggestions;
    if (!table) return fail("unsupported_op", "this fake has no suggest");
    if (opts.documentId !== undefined && !this.#openDocs.has(opts.documentId)) {
      return {
        ok: false,
        error: {
          code: "bad_request",
          reason: "document_unknown",
          message: `suggest: unknown document "${opts.documentId}"; open it with "documentStats" first`,
        },
      };
    }
    const documentCoverage = opts.documentId !== undefined ? ("complete" as const) : undefined;
    if (this.#data.known.includes(word))
      return {
        ok: true,
        value: {
          status: "accepted",
          suggestions: [],
          complete: true,
          ...(documentCoverage !== undefined ? { documentCoverage } : {}),
        },
      };
    const found = table[word] ?? [];
    return {
      ok: true,
      value: {
        status: found.length ? "suggestions" : "none",
        suggestions: found.map((w) => ({ word: w, kind: "edit" as const, edits: 1 })),
        complete: true,
        ...(documentCoverage !== undefined ? { documentCoverage } : {}),
      },
    };
  }

  async segment<R extends SegmentRequest>(
    request: R,
    opts: RequestOptions = {},
  ): Promise<Result<SegmentResult<R>>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    const r = fakeSegment(request);
    // The caller's `R` names the shape of `request.mode`, which `fakeSegment` returns.
    return r as Result<SegmentResult<R>>;
  }

  async dispose(): Promise<void> {
    this.#loaded = false;
    this.#openDocs.clear();
    this.#set({ kind: "idle" });
  }
}
