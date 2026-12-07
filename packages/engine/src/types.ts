// First cut of the engine types. Analysis shapes follow Motif's ParserReading and
// ParserReadingMorph (src/SIL.Motif.Contract/Responses/ParseAnalysis.cs); screen rows
// follow PanGloss `screen-row` (index, wordform, outcome, reason).

export interface ParserReadingMorph {
  /** Allomorph with its morph-type markers, for example `-a`. */
  form: string;
  /** Sense gloss. */
  gloss: string;
  /** Interlinear category abbreviation, for example `v` or `v:Any`. */
  category: string;
  inflectionType?: string;
  /** True when the root was guessed rather than found in the lexicon. */
  guessed: boolean;
  /** A `silfw:` link to the FieldWorks object. */
  fieldWorksLink?: string;
}

export interface ParserReading {
  morphs: ParserReadingMorph[];
  signature?: string;
}

export interface WordAnalysis {
  word: string;
  readings: ParserReading[];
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
  readings: ParserReading[];
}

export type Result<T, E = EngineError> = { ok: true; value: T } | { ok: false; error: E };

export interface EngineError {
  code: string;
  message: string;
}
