export type WsId = string;

/** One string per writing system: `<AUni ws>` or the runs of an `<AStr ws>`. */
export interface MultiStr {
  [ws: WsId]: string;
}

export interface WsInfo {
  id: WsId;
  kind: "vern" | "analysis";
  /** From the LDML `characterOrder`; false when there is no LDML. */
  rtl: boolean;
  /** First `sil:font` whose `types` contains `default`. */
  fontFamily?: string;
  /** First of the project's current (Cur*Wss) list for its kind. */
  isDefault: boolean;
  /** Main exemplar set, expanded to one string per character (or `{multi}` sequence). */
  exemplar?: string[];
  auxiliary?: string[];
  punctuation?: string[];
  /** Where the LDML came from, for diagnostics. */
  ldml: "project" | "repository" | "none";
  /** Why the LDML could not be read (malformed or unreadable); `ldml` is then "none". */
  ldmlProblem?: string;
}

export interface Allomorph {
  id: string;
  form: MultiStr;
  /** Morph type name (MultiStr), empty when the reference is dangling. */
  morphType: MultiStr;
  markers?: { prefix?: string; postfix?: string };
  /** MoAffixProcess only: ids of the Input and Output MoRuleFormItem objects. */
  process?: { input: string[]; output: string[] };
}

export interface Sense {
  id: string;
  gloss: MultiStr;
  definition?: MultiStr;
  posAbbr?: MultiStr;
  posName?: MultiStr;
  msaId?: string;
}

export interface Entry {
  id: string;
  headword: MultiStr;
  citationForm?: MultiStr;
  lexemeForm: MultiStr;
  morphType: MultiStr;
  homograph?: number;
  allomorphs: Allomorph[];
  senses: Sense[];
  /** Ids only (LexEntryRef objects); variants are not resolved yet. */
  entryRefs: string[];
}

export interface Msa {
  id: string;
  kind: "stem" | "inflectional" | "derivational" | "affix";
  partOfSpeech?: string;
  fromPartOfSpeech?: string;
  toPartOfSpeech?: string;
}

export interface PartOfSpeech {
  id: string;
  name: MultiStr;
  abbreviation: MultiStr;
}

/** SpellingStatusStates: 0 undecided, 1 correct, 2 incorrect (mapping read from code use, unverified). */
export type SpellingStatus = "undecided" | "correct" | "incorrect" | "unknown";

export interface Wordform {
  id: string;
  form: MultiStr;
  spellingStatus: SpellingStatus;
}

export interface Run {
  ws: WsId;
  text: string;
  /** Run properties as stored (`bold`, `namedStyle`, `externalLink`, ...); only when there are any. */
  attrs?: Record<string, string>;
}

export interface Paragraph {
  id: string;
  runs: Run[];
  /** The paragraph's `namedStyle`, when its StyleRules name one. */
  style?: string;
  /** The other `<Prop>` attributes of the paragraph's StyleRules. */
  props?: Record<string, string>;
}

/** One item of the "Grammar Guide" possibility list: a part (depth 1) or a section below it. */
export interface GuideItem {
  id: string;
  /** The `GDR-n` abbreviation Motif numbers sections with; empty for an unnumbered part. */
  abbreviation: string;
  name: MultiStr;
  depth: number;
  parentId?: string;
  /** The item's Discussion text, as FieldWorks paragraphs (styled runs). */
  paragraphs: Paragraph[];
}

export interface Guide {
  listId: string;
  name: MultiStr;
  /** Depth-first: a part, then its sections. */
  items: GuideItem[];
}

export interface FwText {
  id: string;
  title: MultiStr;
  paragraphs: Paragraph[];
}

/** A text, paragraph or segment a Guide link names, read from the project; never written back. */
export interface FwReference {
  guid: string;
  kind: "text" | "paragraph" | "segment";
  textId: string;
  textTitle: MultiStr;
  /** 1-based, for a paragraph or segment. */
  paragraphNumber?: number;
  /** 1-based within its paragraph. */
  segmentNumber?: number;
  paragraphs: Paragraph[];
  /** Paragraphs of a Text left out to keep the preview short. */
  omitted: number;
}

export interface IndexCounts {
  entries: number;
  senses: number;
  allomorphs: number;
  msas: number;
  partsOfSpeech: number;
  morphTypes: number;
  wordforms: number;
  texts: number;
  paragraphs: number;
}
