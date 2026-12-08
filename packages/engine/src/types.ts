// Engine types. Analysis shapes follow docs/design/analysis.md (a superset of Motif's
// ParserReadingMorph); screen rows follow PanGloss `screen-row` (index, wordform, outcome, reason).

/** Writing-system id, for example `id` or `en`. */
export type WsId = string;

/**
 * How a parse ended. `ok` with no analyses is reported as `no-parse`; PanGloss `SKIPPED` (a word
 * with characters outside the phoneme inventory) is `invalid-shape`.
 */
export type ParseStatus = "ok" | "no-parse" | "invalid-shape" | "cap" | "timeout" | "memcap";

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
  entryId: string;
  formId: string;
  msaId: string;
  inflTypeId?: string;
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

export interface AnalyzeOptions {
  /** `full` asks for trace details (morphs); `light` is the plain parse (status and signature). */
  detail?: AnalysisDetail;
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
}

export interface EntrySense {
  gloss: string;
  definition?: string;
}

export interface EntryCard {
  id: string;
  headword: string;
  category?: string;
  senses: EntrySense[];
}

export type ScreenOutcome = "yes" | "no" | "undecided";

export interface ScreenRow {
  /** 0-based index of the input line. */
  index: number;
  /** The word form, echoed exactly. */
  wordform: string;
  outcome: ScreenOutcome;
  /** Present, and required, when the outcome is `undecided`. */
  reason?: string;
}

/** A search query. v0 carries the text form; the `motif.query.v2` AST comes later. */
export interface Query {
  text: string;
}

export interface SearchHit {
  wordform: string;
  analyses: Analysis[];
}

export type Result<T, E = EngineError> = { ok: true; value: T } | { ok: false; error: E };

export interface EngineError {
  code: string;
  message: string;
}

/** Which grammar answers, from serve `ready`. Opaque ids: compare for equality only. */
export interface GrammarInfo {
  grammarId: string;
  configHash?: string;
  /** False when the build cannot tell itself apart (`grammarId` ends with `+unknown`). */
  cacheable: boolean;
}

/** The rest of the `ready` identity, as sent. */
export interface ReadyInfo {
  grammar?: GrammarInfo;
  grammarIdParts?: { semantic?: string; writingSystems?: string; engineBuild?: string };
  capabilities?: string[];
  engine?: { version?: string; build?: string };
  limits?: Record<string, number>;
}

/** What the engine is doing, for the status bar. */
export type EngineState =
  | { kind: "idle" }
  | { kind: "loading"; project: string }
  | ({ kind: "ready"; project: string; loadMs: number } & ReadyInfo)
  | { kind: "error"; project?: string; error: EngineError };
