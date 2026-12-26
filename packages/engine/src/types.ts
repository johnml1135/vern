import type { CasePolicy } from "./config/types.ts";
import type { AuthoredRef, CanonicalFeature, ClassSignature } from "./roots/types.ts";
// Engine types. Analysis shapes follow docs/design/analysis.md (a superset of Motif's
// ParserReadingMorph); screen rows follow PanGloss `screen-row` (index, wordform, the query's answer, reason).

/** Writing-system id, for example `id` or `en`. */
export type WsId = string;

/**
 * How a parse ended. `ok` with no analyses is reported as `no-parse`; PanGloss `SKIPPED` (a word
 * with characters outside the phoneme inventory) is `invalid-shape`.
 */
export type ParseStatus = "ok" | "no-parse" | "invalid-shape" | "cap" | "timeout" | "memcap";

/** Statuses where the parse finished, so no analysis means the word does not parse. */
export const SETTLED_STATUSES: readonly ParseStatus[] = ["ok", "no-parse", "invalid-shape"];

export type MorphKind = "stem" | "inflectional" | "derivational" | "other";

/** One morpheme of one analysis, from a trace-details `morphs[]` item. */
export interface Morph {
  /** Underlying allomorph, for example `meⁿ`. */
  form: string;
  formWs: WsId;
  /** The entry headword, for example `meN`. */
  headword: string;
  gloss: string;
  glossWs: WsId;
  category?: { abbr: string; name: string; id: string };
  kind: MorphKind;
  slot?: { id: string; name: string; optional: boolean };
  /** True when the root was guessed rather than found in the lexicon. */
  guessed: boolean;
  /** The lexicon entry's guid; the `silfw:` link to it is built from this one field (`silfwLink` in ui). */
  entryId: string;
  formId: string;
  msaId: string;
  inflTypeId?: string;
  /**
   * The root is an Added stem (its id in the roots document): it has no FieldWorks form or MSA, and `entryId` is the
   * entry it overrides, else empty.
   */
  suppliedEntry?: string;
  /** The sense the gloss came from (the gloss's `sourceId`), when the engine says. */
  senseId?: string;
}

export interface Analysis {
  id: string;
  index: number;
  /** PanGloss's joined surface string; the `+?` joiner is not parsed. */
  surface: string;
  morphs: Morph[];
  guessed: boolean;
}

export type AnalysisDetail = "light" | "full";

export type RequestLane = "interactive" | "background";

/** Per-call options of an engine request. */
export interface RequestOptions {
  /**
   * Which queue the request waits in. `pangloss serve` answers one request at a time, so `interactive` (the default:
   * quick fix, hover, suggest, stems, a page the person is looking at) is sent before every queued `background` request
   * (workspace scan, Word Report, folder checks) and waits behind at most the one background request already running.
   * Background callers send small batches so that one is short (#437).
   */
  lane?: RequestLane;
  /** Aborting cancels the request in PanGloss (`cancel` op); the call then returns the error code `cancelled`. */
  signal?: AbortSignal;
}

/** Which form of a word a `parse` request with `casePolicy` read (`PanGloss #1584`, v0.53.0). */
export type CaseForm = "written" | "lowercase";

export interface AnalyzeOptions extends RequestOptions {
  /** `full` asks for trace details (morphs); `light` is the plain parse (status and signature). */
  detail?: AnalysisDetail;
  /** Parse as `check` reads a word under this policy (`PanGloss #1584`, v0.53.0). */
  casePolicy?: CasePolicy;
}

export interface ReadingsOptions extends RequestOptions {
  /** Parse as `check` reads a word under this policy (`PanGloss #1584`, v0.53.0). */
  casePolicy?: CasePolicy;
}

/** One morph of an untraced reading: the source form, MSA and (optional) inflection type ids, nothing the trace adds. */
export interface ReadingMorph {
  /** Empty, as `msa` is, for the root of an Added stem. */
  form: string;
  msa: string;
  inflType?: string;
  /** The root's id in the roots document, when it is an Added stem. */
  suppliedEntry?: string;
  /** The FieldWorks entry that Added stem overrides. */
  overridesEntry?: string;
}

/**
 * What an untraced parse (`parse` with `analyses: true`) says of a word: each reading's ordered morph ids. No
 * headwords or glosses (that is the trace); a parse this cheap can settle a search. `unavailable` readings could
 * not be projected to ids, so a word whose only readings are unavailable is not a `no-parse`.
 */
export interface WordReadings {
  word: string;
  status: ParseStatus;
  capped: boolean;
  readings: ReadingMorph[][];
  /** Readings that could not be projected to ids. */
  unavailable: number;
  /** Which form was read (`written` or `lowercase`) when `casePolicy` was sent (`PanGloss #1584`). */
  form?: CaseForm;
}

export interface WordAnalysis {
  word: string;
  /** What was asked for. A `light` result has a signature and no analyses. */
  detail: AnalysisDetail;
  status: ParseStatus;
  /** Empty for `light`. */
  analyses: Analysis[];
  /** The plain-parse signature, for example `+|mem+?baca`; `-` means no parse. */
  signature?: string;
  capped: boolean;
  guessed: boolean;
  workSteps: number;
  elapsedMs: number;
  /** Echoed from the serve `result`; absent when the binary does not send it. */
  grammarId?: string;
  configHash?: string;
  /** Which form was read (`written` or `lowercase`) when `casePolicy` was sent (`PanGloss #1584`). */
  form?: CaseForm;
}

/** One object of a screen query (PanGloss screen.md, "Kinds and ids"): a root by its entry, an affix by its MSA or inflection type. */
export interface ScreenObject {
  kind: string;
  id?: string;
  /** Without it, an id the grammar does not hold refuses the query. */
  mayBeAbsent?: boolean;
}

/** The screen's answer for one wordform and the query: `no` is proof, `maybe` is not excluded, `undecided` is unproven. */
export type QueryAnswer = "maybe" | "no" | "undecided";

/** Options for `screen` (`PanGloss #1584` adds `casePolicy` in v0.53.0). */
export interface ScreenOptions extends RequestOptions {
  /** `written-then-lower` or `exact`; absent screens words exactly as written with no text policy. */
  casePolicy?: CasePolicy;
}

/**
 * The answer for one wordform. `index` is its position in the list sent. The wire's `rows[].queries.<name>`
 * is `answer`; its row-level `outcome` (yes/no/undecided) is the plain screen's and is not read.
 */
export interface ScreenRow {
  index: number;
  wordform: string;
  answer: QueryAnswer;
  /** Present for `undecided`: the screen's stable reason code. */
  reason?: string;
  /** With a request's `casePolicy`, on a row not ruled out: which form of the word answered (`PanGloss #1584`). */
  form?: CaseForm;
}

/** One queried object as the screen resolved it (the summary's `queries.<name>.members`). */
export interface QueryMemberStatus {
  kind: string;
  id?: string;
  status: string;
  code?: string;
  /** How many grammar objects the id marked. */
  matched?: number;
}

/**
 * How the screen took the query. `refused`: the screen could not follow it, so every row is `undecided`;
 * `code` says why (`mark.*` for an object it could not follow, a build or budget code otherwise) and
 * `detail` carries the build's own words when the cascade could not be built. `absent`: every object is
 * missing from the grammar, every row `no`.
 */
export interface QueryStatus {
  state: "followed" | "absent" | "refused";
  code?: string;
  detail?: string;
  members: QueryMemberStatus[];
}

/** What `PanGlossEngine.screen` returns: one row per wordform sent, in order, and how the query was taken. */
export interface ScreenResult {
  rows: ScreenRow[];
  status: QueryStatus;
}

/**
 * The `or` and `morph` nodes of motif.query.v2's `expr` (query.schema.json). `morph` is a string:
 * `entry:ID` (a stem or affix entry) or `msa:ID` (an affix MSA or inflection type). The other
 * spellings (`form:`, `root:`, class tokens, bare guids) and every other node are refused with
 * `unsupported_query`.
 *
 * `msa:` names an affix MSA or an inflection type. Motif also lets it name a stem MSA; the screen
 * answers that `mark.kind-mismatch`, so the search returns `query_refused` naming the code.
 */
export type QueryExpr = { or: QueryExpr[] } | { morph: string };

/** A search query: a subset of Motif `motif.query.v2` (ADR 0036): wordforms with a reading that has the morph. */
export interface Query {
  version: "motif.query.v2";
  from: "wordforms";
  where?: QueryExpr;
}

/**
 * How one wordform answers a query. `confirmed`: an analysis uses a queried object. `maybe` and
 * `undecided` are the screen's answers where the parse could not settle it (`reason` says why); `no`
 * is the screen's `no`, or a parse with no analysis using the object.
 */
export type SearchAnswer = "confirmed" | "maybe" | "no" | "undecided";

export interface SearchHit {
  wordform: string;
  answer: SearchAnswer;
  /** A stable code when `answer` is `maybe` or `undecided`. */
  reason?: string;
  /** The analyses that use a queried object; empty unless `confirmed`. */
  analyses: Analysis[];
}

export type Result<T, E = EngineError> = { ok: true; value: T } | { ok: false; error: E };

export interface EngineError {
  code: string;
  message: string;
  /** The language a refused dictionary pack was for (serve `fatal` bad_request), when it names one. */
  language?: string;
  /** A refusal's `reason` (a `lexicon_invalid` names why: `duplicate_entry_id`, `invalid_json`, ...). */
  reason?: string;
  /** A refusal's `supported` (`lexicon_schema_unsupported`: the schema version the server reads). */
  supported?: number;
  /** 1-based line number of a refused TOML document (`wordLists`, `textPolicy`, `suggestWeights`; PanGloss #1586). */
  line?: number;
  /** 1-based Unicode scalar column of a refused TOML document (PanGloss #1586). */
  column?: number;
}

/** One entry PanGloss holds but cannot use, from the `lexicon` answer's `inactive[]`. */
export interface InactiveStem {
  id: string;
  stem: string;
  /** As the loader reports it: `invalidShape` or `missingSignature:<sig id>`. */
  diagnostics: string[];
}

/** The answer to serve op `lexicon` (PanGloss #1112, v0.39.27). */
export interface LexiconReport {
  revision: string;
  /** False when the document equals the lexicon the session already held. */
  changed: boolean;
  /** `sourceGrammarFingerprint` equals the session's. */
  exactMatch: boolean;
  /** The fingerprint differs and every entry still works. */
  compatibleMigration: boolean;
  /** Every entry id the grammar cannot use. */
  inactiveEntries: string[];
  /** Entry ids now in the official grammar (not failures). */
  supersededEntries: string[];
  /**
   * The `sourceGrammarFingerprint` a LexiconDocument for the session's current grammar carries (PanGloss #1129):
   * the value to store when writing the roots file, after which the next load answers `exactMatch`. Absent (or
   * empty) from a PanGloss that does not send it: the report is kept and nothing is recorded.
   */
  grammarFingerprint?: string;
  /** Entries in the document whatever their state (superseded ones count here). */
  entryCount: number;
  /** The inactive entries in detail, at most 100 in id order. */
  inactive: InactiveStem[];
  /** The `inactive` list was cut at 100. */
  truncated: boolean;
  /** 64-hex hash of PanGloss inputs after this lexicon replacement (PanGloss #1397); absent on older binaries. */
  readonly inputsStamp?: string | undefined;
}

/** Which list inside a `pangloss-word-lists/v2` document an edit targets. */
export type WordListName = "accepted" | "ignored";

/** How `add` handles a word already present (under NFD) in the opposite list. */
export type WordListConflict = "move" | "skip";

/** One atomic edit in a `wordLists` `mode: "patch"` request (`PanGloss #1746`, v0.54.0). */
export type WordListEdit =
  | { op: "add"; list: WordListName; words: string[]; onConflict?: WordListConflict }
  | { op: "remove"; list: WordListName; words: string[] };

/** Operation mode for `wordLists`. */
export type WordListsMode = "replace" | "patch";

/** A `wordLists` `mode: "patch"` request: edits a document losslessly without changing session state. */
export interface WordListsPatchRequest {
  /** Optional inline `pangloss-word-lists/v2` TOML document. */
  document?: string;
  /** Optional path to a UTF-8 `pangloss-word-lists/v2` TOML file. */
  path?: string;
  /** Required when `document`/`path` is omitted or blank; must match document `language` when both are sent. */
  language?: string;
  /** Atomic list edits applied in order. */
  edits: WordListEdit[];
}

/**
 * What `wordLists` takes: in `"replace"` (the default), exactly one of a `pangloss-word-lists/v2` document as TOML text
 * or the `path` of a UTF-8 TOML file; in `"patch"`, optional `document`/`path`, optional `language`, and `edits`.
 * Vern sends text, so an unsaved or just-rewritten list needs no file and the serve reads what Vern read.
 */
export type WordListsRequest =
  | { mode?: "replace"; document: string }
  | { mode?: "replace"; path: string }
  | ({ mode: "patch" } & WordListsPatchRequest);

/** The answer to serve op `wordLists` (PanGloss #1328, v0.45.0; patch fields #1746, v0.54.0). */
export interface WordListsReport {
  /** The language as the session writes it (or the patched document's language in `mode: "patch"`). */
  language: string;
  /** SHA-256 of the canonical text, the value `import-fieldworks-words` reports too. */
  sourceSha256: string;
  /** How many accepted and ignored words the session now holds for the language (or the patched doc holds). */
  accepted: number;
  ignored: number;
  /** False when the session already held exactly these lists (always false in `mode: "patch"`). */
  changed: boolean;
  /** Present only in `mode: "patch"`: true when the patched text differs from the input (or a fresh doc was created). */
  documentChanged?: boolean;
  /** Present only in `mode: "patch"`: the updated `pangloss-word-lists/v2` TOML text. */
  patchedDocument?: string;
  /** 64-hex hash of PanGloss inputs after this replacement. */
  readonly inputsStamp?: string | undefined;
}

/** One of the editable string-list fields in a `pangloss-text-policy/v1` document (`PanGloss #1746`). */
export type TextPolicyListField = "joiners" | "strippableEdgeChars" | "contactLanguages";

/** One normalization equivalence rule in `pangloss-text-policy/v1`. */
export interface EquivalenceRule {
  id: string;
  from: string;
  to: string;
  note?: string | null;
}

/** One atomic edit in a `textPolicy` `mode: "patch"` request (`PanGloss #1746`, v0.54.0). */
export type TextPolicyEdit =
  | { op: "setNonWordRule"; key: NonWordRuleKey; value?: boolean | null }
  | { op: "setAllCapsMinLen"; value?: number | null }
  | { op: "listAdd"; list: TextPolicyListField; value: string }
  | { op: "listRemove"; list: TextPolicyListField; value: string }
  | { op: "listReplace"; list: TextPolicyListField; values: string[] }
  | { op: "listReset"; list: TextPolicyListField }
  | { op: "equivalenceAdd"; rule: EquivalenceRule }
  | { op: "equivalenceUpdate"; rule: EquivalenceRule }
  | { op: "equivalenceRemove"; id: string }
  | { op: "equivalenceReset" };

/** A `textPolicy` `mode: "patch"` request: edits a document losslessly without changing session state. */
export interface TextPolicyPatchRequest {
  /** Optional inline `pangloss-text-policy/v1` TOML document. */
  document?: string;
  /** Optional path to a UTF-8 `pangloss-text-policy/v1` TOML file. */
  path?: string;
  /** Required when `document`/`path` is omitted or blank; must match document `language` when both are sent. */
  language?: string;
  /** Atomic edits applied in order. */
  edits: TextPolicyEdit[];
}

/** Where a text-policy value comes from: the three layers of `pangloss-text-policy/v1`, or this request. */
export type PolicyOrigin = "default" | "pgpack" | "workspace" | "request";

/** The eleven `[non_word_rules]` switches (the numeric `allCapsMinLen` is not one). */
export const NON_WORD_RULE_KEYS = [
  "allCaps",
  "camelCase",
  "digitMixed",
  "emails",
  "emojiMixed",
  "hashtags",
  "mentions",
  "noLetter",
  "pathsAndDates",
  "snakeCase",
  "urls",
] as const;
export type NonWordRuleKey = (typeof NON_WORD_RULE_KEYS)[number];

/** The effective `[non_word_rules]`: PanGloss answers every switch, so none is absent. */
export type NonWordRules = Record<NonWordRuleKey, boolean> & { allCapsMinLen: number };

/** Where each `[non_word_rules]` value came from. */
export type NonWordRulesProvenance = Record<NonWordRuleKey | "allCapsMinLen", PolicyOrigin>;

/**
 * The merged `pangloss-text-policy/v1` PanGloss holds (`default` < `pgpack` < `workspace`). The parts Vern does not edit
 * (`normalization`, `segmentation`, `contactLanguages`, `pack`) are kept as PanGloss answered them.
 */
export interface EffectiveTextPolicy {
  format: string;
  language?: string | undefined;
  contactLanguages: { ordered?: string[] };
  nonWordRules: NonWordRules;
  normalization: Record<string, unknown>;
  pack: { sha256?: string | null; url?: string | null };
  segmentation: { joiners?: string[]; strippableEdgeChars?: string[] };
}

/** Per-key origin of an `EffectiveTextPolicy`; only `nonWordRules` is read key by key, the rest is kept whole. */
export interface TextPolicyProvenance {
  language: PolicyOrigin;
  nonWordRules: NonWordRulesProvenance;
  contactLanguages: Record<string, PolicyOrigin>;
  normalization: Record<string, PolicyOrigin>;
  pack: Record<string, PolicyOrigin>;
  segmentation: Record<string, PolicyOrigin>;
}

/**
 * What serve op `textPolicy` takes (PanGloss v0.48.0, #1460; patch mode v0.54.0, #1746). `get` and `clear` carry no
 * document; `set` carries exactly one of `document` (TOML text, as Vern reads it) and `path` (a UTF-8 file of at most
 * 256 KiB); `patch` carries optional `document`/`path`, optional `language`, and `edits`. No `mode` means `set` with a
 * document or path, else `get`.
 */
export type TextPolicyRequest =
  | { mode?: "get" | "clear" }
  | { mode?: "set"; document: string }
  | { mode?: "set"; path: string }
  | ({ mode: "patch" } & TextPolicyPatchRequest);

/** The answer to serve op `textPolicy`. */
export interface TextPolicyOutcome {
  /** False when the session already held exactly this workspace policy (always false in `mode: "patch"`). */
  changed: boolean;
  /** Present only in `mode: "patch"`: true when the patched text differs from the input (or a fresh doc was created / non-bare doc removed). */
  documentChanged?: boolean;
  /** Present only in `mode: "patch"` when `removed` is not true: the updated `pangloss-text-policy/v1` TOML text. */
  patchedDocument?: string;
  /** Present only in `mode: "patch"`: true when the document became bare (only format, optional language, empty tables, no comments). */
  removed?: boolean;
  /** A `.pgpack` of the project embeds a baseline policy. */
  hasPgpackBaseline: boolean;
  /** A workspace delta (`set`) is in force. */
  hasWorkspaceOverride: boolean;
  /** 64-hex hash of PanGloss inputs after this request; a new value rechecks what was checked. */
  inputsStamp: string;
  /** SHA-256 of the canonical effective policy. */
  sourceSha256: string;
  policy: EffectiveTextPolicy;
  provenance: TextPolicyProvenance;
}

/** Which grammar answers, from serve `ready`. Opaque ids: compare for equality only. */
export interface GrammarInfo {
  grammarId: string;
  configHash?: string;
  /** False when the build cannot tell itself apart (`grammarId` ends with `+unknown`). */
  cacheable: boolean;
}

/** Script direction declared by a writing system's LDML (`ready.writingSystems`). */
export type WritingSystemDirection = "ltr" | "rtl";

/** One writing system entry reported by `ready.writingSystems` (display-only; absent LDML fields are omitted). */
export interface ReadyWritingSystem {
  tag: string;
  direction?: WritingSystemDirection;
  defaultFont?: string;
  default?: boolean;
  exemplar?: string[];
  auxiliary?: string[];
  punctuation?: string[];
}

/** The primary project's current vernacular and analysis writing systems in project order (`ready.writingSystems`). */
export interface ReadyWritingSystems {
  vernacular: ReadyWritingSystem[];
  analysis: ReadyWritingSystem[];
}

/** One loaded Hunspell dictionary pack reported by `ready.dictionaries`. */
export interface ReadyDictionary {
  language: string;
  sourceId: string;
  sourceSha256: string;
  version: string;
  licence: string;
}

/** One loaded spelling-marks document reported by `ready.spellingMarks`. */
export interface ReadySpellingMarks {
  language: string;
  sourceSha256: string;
  correct: number;
  incorrect: number;
  projectGuid?: string;
}

/** One grammar slot in a multi-grammar session (`ready.grammars[]`). */
export interface ReadyGrammar {
  grammarId: string;
  grammarIdParts?: { semantic?: string; writingSystems?: string; engineBuild?: string };
  languages?: string[];
  default?: boolean;
  configHash?: string;
  inputsStamp?: string;
  writingSystems?: ReadyWritingSystems;
  hasScriptInventory?: boolean;
  diagnostics?: ReadyDiagnostic[];
}

/** The rest of the `ready` identity, as sent. */
export interface ReadyInfo {
  grammar?: GrammarInfo;
  grammarIdParts?: { semantic?: string; writingSystems?: string; engineBuild?: string };
  capabilities?: string[];
  /** `ready.suggestStaging`: PanGloss's recommended `firstAnswerMs` and `timeoutMs` for a staged `suggest`; absent when it has none. */
  suggestStaging?: { firstAnswerMs: number; timeoutMs: number };
  engine?: { version?: string; build?: string };
  limits?: ReadyLimits;
  /** `ready.diagnostics`: the grammar's import and compile warnings, as sent; absent when the grammar loaded clean. */
  diagnostics?: ReadyDiagnostic[];
  /** 64-hex hash of all PanGloss inputs (`ready.inputsStamp`, PanGloss #1397); absent on older binaries. */
  readonly inputsStamp?: string | undefined;
  /** Whether the grammar has a non-empty script inventory (`ready.hasScriptInventory`, PanGloss #1441). */
  hasScriptInventory?: boolean;
  /** Display-only writing systems for the primary project (`ready.writingSystems`, v0.51+); absent for XML grammars. */
  writingSystems?: ReadyWritingSystems;
  /** Loaded Hunspell dictionary packs (`ready.dictionaries`); absent when none are loaded. */
  dictionaries?: ReadyDictionary[];
  /** Loaded spelling-marks documents (`ready.spellingMarks`); absent when none are held. */
  spellingMarks?: ReadySpellingMarks[];
  /** All loaded grammars in a multi-grammar session (`ready.grammars`); omitted for single-grammar sessions. */
  grammars?: ReadyGrammar[];
}

/**
 * One `GrammarHealthDiagnostic` of `ready.diagnostics` (serve-protocol.md): `code` is the stable id, for example
 * `fwdata.conflicting-spelling-marks`, `fwdata.unrecognized-enum-value` or `fwdata.missing-required-field`.
 */
export interface ReadyDiagnostic {
  level: string;
  code: string;
  description: string;
  /** What the warning is about (`subjects` of the record), kept as sent; absent when the record has none. */
  subjects?: unknown[];
}

/** `ready.limits`: the per-word ceilings the server's flags set; a bound that is off is absent. */
export interface ReadyLimits {
  /** `--work-cap`: work steps per word. */
  workSteps?: number;
  /** `--word-mem-cap-mib`: retained MiB per word. */
  memMib?: number;
  [bound: string]: number | undefined;
}

/** What the engine is doing, for the status bar. */
export type EngineState =
  | { kind: "idle" }
  | { kind: "loading"; project: string }
  | ({ kind: "ready"; project: string; loadMs: number } & ReadyInfo)
  | { kind: "error"; project?: string; error: EngineError };

/** A stretch of the text to segment: UTF-16 code units of `text`, half-open. `lang` is a writing system tag of the project. */
export interface SegmentSpan {
  start: number;
  end: number;
  lang?: string;
}

/** `[decodedIndex, rawOffset]` or `[decodedIndex, rawOffset, skippedBefore]`; see serve-protocol.md, "offsetMap". */
export type OffsetCheckpoint = readonly [number, number] | readonly [number, number, number];

/**
 * A `segment` request (PanGloss serve op, since v0.39.24). `isWordForming` and `joinsWords` ask about single
 * characters (one Unicode scalar value each, at most 4096) in the writing system `lang` (default: the
 * default vernacular one). `words` splits `text` (at most 1 MiB of UTF-8) into words; `spans` limits it
 * and names each span's writing system, `offsetMap` makes the answer's offsets raw instead of decoded.
 */
export type SegmentRequest =
  | { mode: "isWordForming" | "joinsWords"; chars: string[]; lang?: string }
  | {
      mode: "words";
      text: string;
      spans?: SegmentSpan[];
      offsetMap?: readonly OffsetCheckpoint[];
      /** `"join"`: one hyphen (U+002D, U+2010, U+2011) directly between two word-forming characters joins them into one word. Default `"end"`. */
      hyphens?: "end" | "join";
    };

/** One word: UTF-16 range (decoded, or raw with an offsetMap), its writing system when the grammar has any, and its text as sent. */
export interface SegmentWord {
  start: number;
  end: number;
  lang?: string;
  text: string;
}

/** The answer to a character mode: one boolean per character, and the writing system that judged them. */
export interface SegmentCharsResult {
  results: boolean[];
  lang?: string;
}

/** The answer to `words`, in text order. */
export interface SegmentWordsResult {
  words: SegmentWord[];
}

export type SegmentResult<R extends SegmentRequest> = R extends { mode: "words" }
  ? SegmentWordsResult
  : SegmentCharsResult;

/**
 * One word's spelling verdict, from PanGloss `check` (serve-protocol.md, "Op `check`"). `misspelled` means the
 * search finished and found nothing; `incomplete` means a bound stopped it, so the word may still be right.
 * `skipped` is a check a cancel stopped before it was reached. `ignored` is a word on a person's word list: PanGloss
 * does not mark it, but it is not `accepted` either. `other-script` is a word written in another script than the
 * language's (it carries `foreignLetters`, no `limits`). The statuses are never folded into a boolean.
 */
export type CheckStatus =
  | "accepted"
  | "misspelled"
  | "incomplete"
  | "unknown-language"
  | "mixed"
  | "skipped"
  | "wrong-script"
  | "ignored"
  | "other-script";

/**
 * One look-alike swap (serve-protocol.md, "Wrong-script letters", ADR 0021). `at` counts CODE POINTS from 0 in the
 * word as sent (an NFD word counts its marks), not UTF-16 code units: `utf16Range` in `spell/positions.ts` maps it
 * to an editor range. The scripts are ISO 15924 codes.
 */
export interface ScriptChange {
  at: number;
  from: string;
  to: string;
  fromScript: string;
  toScript: string;
}

/** A look-alike fix PanGloss attaches to a `wrong-script` verdict (#1051): the corrected word (NFC) and each changed letter. */
export interface ScriptFix {
  word: string;
  changes: ScriptChange[];
}

/**
 * A letter of a rejected word that is outside the language's alphabet and has no single look-alike in it
 * (serve-protocol.md, "Wrong-script letters"): "contains Greek λ". `at` counts code points like `ScriptChange.at`.
 */
export interface ForeignLetter {
  at: number;
  letter: string;
  /** ISO 15924. */
  script: string;
}

export interface CheckVerdict {
  status: CheckStatus;
  /** The language that decided, when PanGloss names one. */
  language?: string;
  /** Which form was accepted (`written` or `lowercase`). */
  form?: string;
  /** Why an `incomplete` verdict is incomplete (`capped`, `timed_out`, `invalid_shape`, ...). */
  limits?: string[];
  /**
   * Which source decided: `grammar` (the default when absent), a published `dictionary`, `fieldworks` when a
   * person's FieldWorks SpellingStatus mark on the wordform decided (PanGloss #1113; `form` is then the form the mark was found on), or
   * `wordlist` when a person's own word list did (`accepted` or `ignored`, PanGloss #1328).
   */
  source?: "grammar" | "dictionary" | "fieldworks" | "wordlist";
  /** Set when the reply was malformed and this verdict was lowered to what could be trusted. */
  degraded?: "malformed-wrong-script-fix";
  /** Only on `wrong-script`: the word with its look-alike letters replaced. */
  fix?: ScriptFix;
  /** On a rejected word: its letters outside the alphabet with no single look-alike. Absent when there are none. */
  foreignLetters?: ForeignLetter[];
}

export interface CheckOptions extends RequestOptions {
  /** Ordered languages, as PanGloss `check` takes them; absent means the session language. */
  languages?: string[];
  /** `written-then-lower` (PanGloss default) or `exact`. */
  casePolicy?: CasePolicy;
}

/** One `check` reply: the verdicts in input order and the `inputsStamp` PanGloss stamped on it (PanGloss #1397). */
export interface CheckReply {
  readonly verdicts: CheckVerdict[];
  /** 64-hex hash of the PanGloss inputs that produced these verdicts; absent on older binaries. */
  readonly inputsStamp?: string | undefined;
}

/**
 * The twelve buckets of PanGloss `classify`, in its pipeline-precedence order (serve-protocol.md, Op `classify`). A
 * token is in exactly one. Which of them mean "not a mistake" is PanGloss's to say, not vern's.
 */
export const CLASSIFY_BUCKETS = [
  "accepted",
  "ignored",
  "non-word",
  "encoding-defect",
  "other-script",
  "wrong-script",
  "mixed-script",
  "out-of-inventory",
  "other-language",
  "likely-typo",
  "incomplete",
  "unknown",
] as const;
export type ClassifyBucket = (typeof CLASSIFY_BUCKETS)[number];

/** One token's classification, in input order. `evidence` is PanGloss's own object for the bucket, passed on unread. */
export interface ClassifyResult {
  bucket: ClassifyBucket;
  /** The bucket's name when PanGloss answered one this Vern does not know; `bucket` is then `unknown`. */
  futureBucket?: string;
  /** Which stage decided: `grammar`, `dictionary`, `fieldworks`, `wordlist`, `policy` or `similarity`. */
  source?: string;
  /** The rule that decided, such as `policy.urls`, `script.wrong-script` or `similarity.near-miss`. */
  ruleId?: string;
  /** The language that decided, when PanGloss names one. */
  language?: string;
  evidence?: Record<string, unknown>;
  /** Set only when normalisation rewrote the token or applied an equivalence. */
  normalized?: { text: string; appliedEquivalences?: string[] };
}

export interface ClassifySummaryBucket {
  bucket: ClassifyBucket;
  ruleId?: string;
  types: number;
  tokens: number;
}

/** PanGloss's totals over the processed prefix, sorted by (bucket in precedence order, ruleId). */
export interface ClassifySummary {
  totalTokens: number;
  totalTypes: number;
  processedTokens: number;
  processedTypes: number;
  buckets: ClassifySummaryBucket[];
}

export interface ClassifyOptions extends RequestOptions {
  /** Ordered languages overriding the project's `[contact_languages].ordered`; per-span languages go here. */
  languages?: string[];
  casePolicy?: CasePolicy;
  includeSummary?: boolean;
  /** Bounded near-miss search on rejected words; absent means off. */
  similarity?: {
    enabled: boolean;
    maxSimilarityWords?: number;
    maxCandidates?: number;
    maxResults?: number;
  };
  /** Whole-request deadline in PanGloss (1 to 600000 ms). */
  timeoutMs?: number;
}

/**
 * The answer of one `classify`: results in input order. A deadline or cancel stop returns the processed prefix
 * (`complete: false`, `stopReason` `cancelled` or `timed_out`), so `results.length` is where to resume. `inputsStamp`
 * is the hash of the PanGloss inputs that produced it.
 */
export interface ClassifyOutcome {
  results: ClassifyResult[];
  complete: boolean;
  stopReason?: string;
  inputsStamp?: string | undefined;
  summary?: ClassifySummary;
}

/** Most words one `classify` takes (PanGloss: 1 to 65,536). */
export const CLASSIFY_MAX_WORDS = 65_536;

/** `kind` and `edits` as PanGloss `suggest` reports them (serve-protocol.md, Op `suggest`, v0.39.25). */
export interface Suggestion {
  word: string;
  kind: "script" | "case" | "diacritic" | "edit" | "phonetic";
  edits: number;
  /**
   * The look-alike swaps PanGloss made first: on the `script` suggestion, and on every other suggestion found from the
   * swapped word (`edits` then counts from it). Absent when there were none.
   */
  changes?: ScriptChange[];
}

/**
 * The answer of one `suggest`: the groups of every language tried, flattened in order and deduplicated.
 * `accepted` means the word itself is correct (no fix is offered); `none` means the search finished with nothing.
 */
export type ScreenState = "used" | "building" | "absent" | "refused" | "rootsSupplied" | "failed";

/** Explicit coverage state for a live `documentStats` document (`PanGloss v0.55.0`). */
export type CoverageState = "complete" | "partial";

/** Why a live `documentStats` document's counts are partial (`PanGloss v0.55.0`). */
export type PartialReason = "pending" | "recount" | "cap";

/** One incremental text edit in a `documentStats` request (`PanGloss v0.55.0`). */
export interface TextEditRequest {
  /** Text inserted by the edit, segmented and NFC-normalized with the session's profile. */
  added: string;
  /** Text removed by the edit, segmented and NFC-normalized with the session's profile. */
  removed: string;
}

/** Active session limits returned by `documentStats` (`PanGloss v0.55.0`). */
export interface DocumentStatsLimits {
  /** Maximum tracked bytes across all open documents in a session (`0` disables live counting). */
  maxBytes: number;
  /** Maximum number of concurrently open documents in a session (`0` disables live counting). */
  maxDocs: number;
}

/** Explicit coverage report for a live document's counts (`documentStats.coverage`). */
export interface DocumentStatsCoverage {
  checkedTypes: number;
  incompleteTypes: number;
  pendingTypes: number;
  reason?: PartialReason;
  revision: string;
  state: CoverageState;
  tokens: number;
  types: number;
  uncountedTypes: number;
  unparsedTypes: number;
}

/** Word/token totals of counted words in a live document (`documentStats.totals`). */
export interface DocumentStatsTotals {
  incompleteTypes: number;
  parsedTypes: number;
  tokens: number;
  types: number;
  unparsedTypes: number;
}

/** Request payload for serve op `documentStats` (`PanGloss v0.55.0`). */
export interface DocumentStatsRequest {
  /** Host document identifier, non-empty and at most 256 UTF-8 bytes. */
  documentId: string;
  /** Incremental text edits in order; exclusive with `replace` and `close`. */
  edits?: TextEditRequest[];
  /** Whole document text to resync from scratch; exclusive with `edits` and `close`. */
  replace?: string;
  /** `true` closes `documentId` and frees its tracked bytes; exclusive with `edits`, `replace`, `include` and `maxChecks`. */
  close?: true;
  /** Target grammar by language tag (ASCII case-insensitive); exclusive with `grammarId`. */
  language?: string;
  /** Target grammar by `ready.grammars[].grammarId`; exclusive with `language`. */
  grammarId?: string;
  /** Optional extra payload: `"stats"` returns the `pangloss.morpheme-stats/2` snapshot. */
  include?: "stats";
  /** Most new or pending distinct words to check in this call, 0 to 4096. `0` records additions without parsing. */
  maxChecks?: number;
  maxWork?: number;
  wordTimeoutMs?: number;
  maxMemMib?: number;
  signal?: AbortSignal;
  lane?: RequestLane;
}

/** The answer to serve op `documentStats` (`PanGloss v0.55.0`). */
export interface DocumentStatsOutcome {
  documentId: string;
  open: boolean;
  openDocs: number;
  usedBytes: number;
  limits: DocumentStatsLimits;
  coverage?: DocumentStatsCoverage;
  totals?: DocumentStatsTotals;
  stopReason?: string;
}

export interface SuggestOutcome {
  status: "suggestions" | "none" | "accepted" | "unknown-language";
  suggestions: Suggestion[];
  /** False when the search stopped early (`deadline`, `cancelled`, `max_suggestions`); the list is then what was found so far. */
  complete: boolean;
  stopReason?: string;
  /**
   * Why the screen did or did not back this search, a top-level field of the reply (serve-protocol.md, op `suggest`):
   * only `building` means a later ask may find it built.
   */
  screen?: ScreenState;
  /** The edit distance the search was capped at; 1 when the screen was not used. Absent when not said. */
  maxEditsApplied?: number;
  /** `fieldworks` when an `accepted` answer is a person's FieldWorks "correct" mark, not the grammar or a dictionary. */
  acceptedBy?: "fieldworks";
  /** Coverage state of the `documentId` requested, absent when `documentId` was omitted (`PanGloss v0.55.0`). */
  documentCoverage?: CoverageState;
}

export interface SuggestOptions extends RequestOptions {
  languages?: string[];
  maxSuggestions?: number;
  maxEdits?: number;
  timeoutMs?: number;
  /**
   * Optional open `documentStats` document id whose live counts participate in Layer-1 ranking
   * and whose coverage state is reported in `documentCoverage` (`PanGloss v0.55.0`).
   */
  documentId?: string;
  /**
   * Ask for a first answer: PanGloss sends a partial (`stage: 1`) after this many milliseconds if the search is still
   * running, then the final reply. Sent only when `ready.suggestStaging` is present; dropped otherwise, and `onPartial`
   * is then never called.
   */
  firstAnswerMs?: number;
  /** Called with the partial outcome (`complete: false`, `stopReason: "stage"`) before the final one is returned. */
  onPartial?: (partial: SuggestOutcome) => void;
  /** Keyboard-aware edit costs, from `keyboardCostTable` (PanGloss v0.44.0 takes it on every `suggest`). */
  costTable?: CostTable;
}

/**
 * `pangloss.costTable/1` (PanGloss docs/formats/cost-table.md): sparse; listed pairs are cheaper than `defaultCosts`.
 * PanGloss builds it (`keyboardCostTable`); vern only passes it to `suggest` unchanged.
 */
export interface CostTable {
  schema: "pangloss.costTable";
  schemaVersion: 1;
  id: string;
  version: string;
  source: string;
  defaultCosts: { sub: number; ins: number; del: number; trans: number };
  /** `sub[intended][typed]`. */
  sub: Record<string, Record<string, number>>;
  ins: Record<string, number>;
  del: Record<string, number>;
  /** `trans["xy"]`: typed xy, meant yx. Empty means `defaultCosts.trans`. */
  trans: Record<string, number>;
}

/** What a `keyboardCostTable` call is built from. There is no empty request: PanGloss would answer US QWERTY. */
export type KeyboardCostTableRequest =
  /** A CLDR layout id (`fr-windows`). */
  | { layout: string }
  /** A BCP 47 tag; PanGloss picks the language's layout, or answers `unknown_keyboard`. */
  | { language: string }
  /** A compiled Keyman keyboard: standard padded base64 of at most 512 KiB decoded. */
  | { kmx: string; keyboardId: string; keyboardVersion: string };

/** Largest `.kmx` `keyboardCostTable` takes, decoded (PanGloss `serve-protocol.md`). */
export const KMX_MAX_BYTES = 512 * 1024;

/** What PanGloss's `.kmx` reader recovered and left out (`KmxRecovery`). */
export interface KmxRecovery {
  /** Keys (layer and ISO position) a plain one-key rule typed; keys with no rule at all are not counted. */
  keysRecovered: number;
  /** Keys a rule targeted but none typed as one letter (deadkey, context rule): left out of the table. */
  keysNotRecovered: number;
  layersRecovered: string[];
  layersNotRecovered: string[];
  deadkeyRules: number;
  contextRules: number;
  otherSkippedRules: number;
  /** One plain sentence per thing left out. */
  notes: string[];
}

/** The answer of `keyboardCostTable`. */
export interface KeyboardCostTable {
  costTable: CostTable;
  /** The CLDR layout id the table was built from, or `keyman:<id>` for a `kmx`. */
  layout: string;
  layoutName: string;
  chosenBy: "layout" | "language" | "kmx" | "default";
  /** A `language` pick PanGloss's map marks as a guess a person should confirm. */
  uncertain: boolean;
  kmx?: KmxRecovery;
}

/** Most words vern asks `stems` about in one call. v0.39.26 takes one `word` a request, so this is vern's own bound; PanGloss #1084 will batch. */
export const STEMS_MAX_WORDS = 500;
/** The words `stems` takes per request is 500. `limit` is optional (v0.40.0, PanGloss #1269): at least 1 stem, no top; absent is every choice found within the deadline. */

/**
 * The pseudo capability that says `stems` takes `words[]` (PanGloss #1122, v0.39.28). It is not in `ready`: the
 * serve engine adds it when `pangloss --describe` carries `interfaces.serveOps.stems.batch: "results"`
 * (`describeHasStemsBatch`), and a binary without that key never gets it.
 */
export const STEMS_BATCH_CAPABILITY = "stems.batch";

/** How a proposed parse reads: the word's morphemes in surface order (the stem as written, each affix by its id) and the stem's place. */
export interface StemParse {
  morphemes: string[];
  rootIndex: number;
}

/** One part of a class's name: its part of speech, an inflection class or a rule feature (PanGloss #1262, v0.41.0). */
export interface ClassPart {
  kind: "pos" | "inflectionClass" | "ruleFeature";
  id: string;
  name: string;
}

/**
 * What names a stem class for a person (PanGloss #1262): `name` is the inflection-class name users know (else the part
 * of speech), `parts` what it is made of, `sampleRoots` at most three citation forms of roots in the class.
 */
export interface ClassInfo {
  name: string;
  parts: ClassPart[];
  sampleRoots: string[];
}

/**
 * Display metadata for a non-root morpheme in a `stems` parse (PanGloss #1432, v0.45.0): `form` is the surface or
 * citation form (never empty), `gloss` the authored gloss when present, and `kind` the affix kind when known.
 */
export interface MorphemeDisplayInfo {
  readonly form: string;
  readonly gloss?: string;
  readonly kind?: string;
}

/**
 * One proposed root for a word: the stem (one choice per stem), the classes that fit it best first (each a
 * `ClassSignature`, whose `id` is the key), and the parse the word gets with the first class.
 */
export interface StemChoice {
  stem: string;
  /** Ranked, best first; never empty. PanGloss orders by fewest morphemes, most entries, then id. */
  classes: ClassSignature[];
  /** Ids of the `classes` PanGloss flags `properNoun` (from the GOLD ProperNoun POS): the gloss defaults to the name. Absent: none said. */
  properNoun?: string[];
  /** The naming info of each of `classes`, by class id (the reply's `classInfo`, one entry per class of this choice). */
  info: Record<string, ClassInfo>;
  parse: StemParse;
  /**
   * Display info for each non-root morpheme in `parse.morphemes` (`i !== parse.rootIndex`), keyed by authored
   * morpheme key (from the reply's `morphemeInfo`).
   */
  morphemeInfo?: Readonly<Record<string, MorphemeDisplayInfo>>;
}

/** What a word's proposal came to: `unavailable` is a grammar with no lexical pattern to guess from, `accepted` a word it already parses. */
export type StemsStatus = "choices" | "none" | "accepted" | "unavailable";

export interface WordStems {
  word: string;
  status: StemsStatus;
  choices: StemChoice[];
  /** False when this word's own search ran out (deadline, work or memory); `choices` are the ones found. Never a "no root". */
  complete: boolean;
  stopReason?: string;
}

/** One word explained by a grouped root candidate (`stems` with `groupByStem: true`, PanGloss #1749). */
export interface StemCandidateWord {
  /** The explained word in NFC. */
  word: string;
  /** Token count from `wordCounts`, or `1` when the word was not listed. */
  count: number;
  /** First parse of this word that yielded the candidate's stem. */
  parse: StemParse;
  /** Display info for each non-root morpheme in `parse.morphemes`, omitted when empty. */
  morphemeInfo?: Readonly<Record<string, MorphemeDisplayInfo>>;
}

/** One cross-word grouped root candidate (`stems` with `groupByStem: true`, PanGloss #1749). */
export interface StemCandidate {
  /** Grouping key: the NFC-normalized stem. */
  stem: string;
  /** Number of distinct words explained (`words.length`). */
  wordCount: number;
  /** Saturating sum of `count` across `words`. */
  tokens: number;
  /** All distinct classes proposed for this stem across its explained words, ranked. Never empty. */
  classes: ClassSignature[];
  /** Ids of `classes` PanGloss flags `properNoun`. Absent: none said. */
  properNoun?: string[];
  /** Naming info for each of `classes`, by class id. */
  info: Record<string, ClassInfo>;
  /** Distinct explained words, sorted by `count` DESC, then `word` ASC. */
  words: StemCandidateWord[];
}

/**
 * The answer of one `stems` request: results in input order. A deadline or cancel stop returns the finished prefix
 * (`complete: false`, `stopReason`), so `results.length` is where to resume. A stopped answer is never cached.
 */
export interface StemsOutcome {
  results: WordStems[];
  complete: boolean;
  stopReason?: string;
  /** Cross-word grouped candidates, present only when `groupByStem: true` (including `[]`). */
  candidates?: StemCandidate[];
}

/**
 * The answer of the "Other..." preview (`stems {word, stem, class}`): does the word parse with this one stem added,
 * and how. Never cached.
 */
export interface StemPreview {
  parses: boolean;
  parse?: StemParse;
  /**
   * Display info for each non-root morpheme in `parse.morphemes` (`i !== parse.rootIndex`), keyed by authored
   * morpheme key (from the reply's `morphemeInfo`).
   */
  morphemeInfo?: Readonly<Record<string, MorphemeDisplayInfo>>;
}

/**
 * One class an added stem can be stored in, as `inventory` lists it (PanGloss #1111): the same class as a `stems`
 * choice, by the same `sig_` id.
 */
export interface StemClassEntry {
  id: string;
  pos: AuthoredRef | null;
  features: CanonicalFeature[];
  mpr: AuthoredRef[];
  canonicalEncoding: string;
  entryCount: number;
  /** From the project's POS catalog; absent means unknown or not a proper noun. */
  properNoun?: true;
  /** What names the class for a person: its name, parts and sample roots. */
  info: ClassInfo;
}

/** Standard Leipzig feature abbreviation and its English full form (`inventory.featureAbbreviations.standard`). */
export interface StandardFeatureAbbreviation {
  abbreviation: string;
  fullForm: string;
}

/** One feature abbreviation used by the project's grammar (`inventory.featureAbbreviations.grammar`). */
export interface GrammarFeatureAbbreviation {
  abbreviation: string;
  fullForm?: string;
  standard: boolean;
}

/** Feature abbreviations returned by PanGloss `inventory` (`#1308`). */
export interface FeatureAbbreviations {
  standard: StandardFeatureAbbreviation[];
  grammar: GrammarFeatureAbbreviation[];
  undefined: string[];
}

/**
 * The answer of `inventory`, reduced to what vern reads. `stemClasses` absent: the grammar cannot hold added stems
 * (never an empty list). A stopped answer (`complete: false`) lists the classes reached so far.
 */
export interface InventoryOutcome {
  complete: boolean;
  stopReason?: string;
  stemClasses?: StemClassEntry[];
  featureAbbreviations?: FeatureAbbreviations;
}

export type LexiconMorphemeKind =
  | "root"
  | "prefix"
  | "suffix"
  | "infix"
  | "clitic"
  | "circumfix"
  | "affix";

export type LexiconMatchedField = "form" | "allomorph" | "citationForm" | "gloss" | "feature";

/** Whether a `lexiconSearch` hit matched the whole field/token, a prefix, a substring, or by fuzzy edit (`PanGloss #1715`). */
export type LexiconMatchKind = "exact" | "prefix" | "substring" | "fuzzy";

export interface MatchedSpan {
  start: number;
  end: number;
}

export interface LexiconSearchOptions extends RequestOptions {
  kind?: LexiconMorphemeKind;
  category?: string;
  slot?: string;
  glossWs?: string;
  entryGuids?: string[];
  senseGuids?: string[];
  msaGuids?: string[];
  matchCase?: boolean;
  wholeWord?: boolean;
  limit?: number;
  costTable?: CostTable;
  maxWork?: number;
  wordTimeoutMs?: number;
  maxMemMib?: number;
}

export interface LexiconSearchRow {
  entryGuid?: string;
  senseGuid?: string;
  msaGuid?: string;
  kind: LexiconMorphemeKind;
  form: string;
  lexemeForm?: string;
  headword?: string;
  homograph?: number;
  citationForm?: string;
  allomorphs?: string[];
  gloss?: string;
  glossWs?: string;
  glosses?: Record<string, string>;
  category?: string;
  slot?: string;
  features?: string[];
  matchKind?: LexiconMatchKind;
  matchedField: LexiconMatchedField;
  matchedSpans: MatchedSpan[];
  score: number;
}

export interface LexiconFacetCounts {
  kind: Record<string, number>;
  category: Record<string, number>;
  slot: Record<string, number>;
}

export interface LexiconSearchOutcome {
  rows: LexiconSearchRow[];
  totalMatched: number;
  didYouMean: string | null;
  counts: LexiconFacetCounts;
  stopReason?: string;
}

/** Morphosyntactic analysis subclass kind returned by `lexiconEntry` (`PanGloss #1751`). */
export type LexiconEntryMsaKind = "stem" | "inflectional" | "derivational" | "affix";

export interface LexiconEntryOptions extends RequestOptions {
  entryIds?: string[];
  senseIds?: string[];
  msaIds?: string[];
  glossWs?: string;
  maxWork?: number;
  wordTimeoutMs?: number;
  maxMemMib?: number;
}

export interface LexiconEntryMarkers {
  prefix?: string;
  postfix?: string;
}

export interface LexiconEntryAllomorph {
  id: string;
  form: Record<string, string>;
  morphType: Record<string, string>;
  markers?: LexiconEntryMarkers;
}

export interface LexiconEntryMsa {
  id: string;
  kind: LexiconEntryMsaKind;
  partOfSpeech?: string;
  fromPartOfSpeech?: string;
  toPartOfSpeech?: string;
}

export interface LexiconEntrySense {
  id: string;
  msaId?: string;
  gloss: Record<string, string>;
  definition?: Record<string, string>;
  posAbbr?: Record<string, string>;
  posName?: Record<string, string>;
}

export interface LexiconEntryItem {
  id: string;
  lexemeForm: Record<string, string>;
  citationForm?: Record<string, string>;
  headword: Record<string, string>;
  homograph?: number;
  morphType: Record<string, string>;
  allomorphs: LexiconEntryAllomorph[];
  msas: LexiconEntryMsa[];
  senses: LexiconEntrySense[];
}

export interface LexiconEntryOutcome {
  entries: LexiconEntryItem[];
  missingIds?: string[];
}

export interface LexiconSuppliedRootsOptions extends RequestOptions {
  /** Optional POS class matched by name, abbreviation, label, or POS GUID/id (NFC, Unicode case-insensitive). */
  class?: string;
  /** Optional whole-gloss filter matched against each active supplied root's untagged gloss (NFC, Unicode case-insensitive). */
  gloss?: string;
  maxWork?: number;
  wordTimeoutMs?: number;
  maxMemMib?: number;
}

/** The answer to serve op `lexiconSuppliedRoots` (PanGloss v0.53.0, #1688). */
export interface LexiconSuppliedRootsOutcome {
  /** True when every active supplied root was inspected; false when stopped early. */
  complete: boolean;
  /** Sorted, deduplicated entry IDs of matching active supplied roots. */
  ids: string[];
  /** Why inspection stopped early (`work_limit`, `deadline`, or `cancelled`). */
  stopReason?: string;
}

export interface StemsOptions extends RequestOptions {
  /** Wall clock of the whole batch in ms, 1 to 10000; PanGloss defaults to 1000. */
  timeoutMs?: number;
  /** Stems per word, 1 or more (a stem lists all its classes); absent asks for every choice found within the deadline. */
  limit?: number;
  /** Group choices across all completed `results` words by NFC stem into `candidates` (PanGloss #1749). */
  groupByStem?: boolean;
  /** Optional map of input word to non-negative token count for `groupByStem: true` (default 1). */
  wordCounts?: Record<string, number>;
}

/** Slot placement zone in a PanGloss inflectional template (`#1309`). */
export type SlotZone = "prefix" | "suffix" | "unspecified";

/** Resolved POS echoed by `templates(pos)` when a filter POS was given. */
export interface TemplatePos {
  guid?: string;
  abbreviation: string;
  name?: string;
}

/** One affix entry inside a `TemplateSlot` (`templates` op, PanGloss v0.46.0 `#1309`). */
export interface TemplateAffix {
  ruleId: string;
  entryGuid?: string;
  senseGuid?: string;
  msaGuid?: string;
  forms: string[];
  gloss?: string;
  features: CanonicalFeature[];
}

/** One slot in a `TemplateEntry`. */
export interface TemplateSlot {
  guid?: string;
  name: string;
  optional: boolean;
  zone: SlotZone;
  affixes: TemplateAffix[];
}

/** One inflectional template returned by `templates`. */
export interface TemplateEntry {
  guid?: string;
  name: string;
  final: boolean;
  slots: TemplateSlot[];
}

export interface TemplatesOptions extends RequestOptions {
  maxWork?: number;
  wordTimeoutMs?: number;
  maxMemMib?: number;
}

export interface TemplatesOutcome {
  pos?: TemplatePos;
  templates: TemplateEntry[];
}

/** FieldWorks MSA class accepted by PanGloss `generate` (`v0.46.0`). */
export type GenerateMsaClass =
  | "MoStemMsa"
  | "MoInflAffMsa"
  | "MoDerivAffMsa"
  | "MoUnclassifiedAffixMsa";

export interface GenerateMorphemeRef {
  entryGuid: string;
  msaGuid: string;
  msaClass?: GenerateMsaClass;
  formGuid?: string;
}

export interface GenerateRequest extends RequestOptions {
  root: GenerateMorphemeRef & { msaClass?: "MoStemMsa" };
  morphemes: GenerateMorphemeRef[];
  trace?: boolean;
  maxSeeds?: number;
  maxTraceSteps?: number;
  maxWork?: number;
  wordTimeoutMs?: number;
  maxMemMib?: number;
  attestedWords?: string[];
  attestedWordsFile?: string;
}

export interface GenerateLimits {
  generationCap: number;
  maxSeeds: number;
  maxTraceSteps: number;
}

export interface GenerateRuleRef {
  kind: string | null;
  id: string | null;
  name: string | null;
  guid: string | null;
}

export interface GenerateStep {
  stratum: string;
  rule: GenerateRuleRef;
  input: string;
  output: string;
  subrule?: number | null;
}

export interface GenerateSpanRun {
  segments: [number, number];
  offsets: [number, number] | null;
}

export interface GenerateMorphemeSpan {
  item: number;
  spans: GenerateSpanRun[] | null;
  reason: string | null;
  rule: GenerateRuleRef | null;
}

export interface GenerateUnattributedSpan {
  segments: [number, number];
  offsets: [number, number] | null;
  reason: string;
  rule: GenerateRuleRef | null;
}

export interface GenerateMorphSpans {
  derivations: number;
  segmentCount: number;
  morphemes: GenerateMorphemeSpan[];
  unattributed: GenerateUnattributedSpan[];
}

export interface GenerateSurface {
  surface: string;
  derivations: number;
  attested?: boolean | null;
  steps?: GenerateStep[];
  stepsUnresolved?: boolean;
  alternatives?: GenerateStep[][];
  normalized?: string | null;
  morphSpans?: GenerateMorphSpans[];
}

export interface GenerateAllomorph {
  role: "root" | "nonHead" | "rule";
  entryGuid: string | null;
  msaGuid: string | null;
  allomorphId: number | null;
  formGuid: string | null;
  shape: string | null;
  ruleName: string | null;
}

export interface GenerateSeed {
  seedKey: string;
  allomorphs: GenerateAllomorph[];
  surfaces: GenerateSurface[];
  traceTruncated: boolean;
}

export interface GenerateOutcome {
  complete: boolean;
  stopReason: string | null;
  workUnits: number;
  seedChoices: number;
  traceSteps: number;
  limits: GenerateLimits;
  seeds: GenerateSeed[];
}
