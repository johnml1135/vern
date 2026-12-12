// Typed document model for FieldWorks Markdown (fwmd). Pure data: no host, no I/O.

/** A run property keyed as it is spelled in fwmd: `bold`, `fontsize`, `p50`, `s6x`, and `s133` for a character style. */
export type Props = Record<string, string>;

/** The FieldWorks object a link names; shared by the link reader and the writer. */
export interface FwLink {
  guid?: string;
  tool?: string;
  tag?: string;
  database?: string;
}

/** Link data of a run: a FieldWorks object (guid, tool, ...) or an external address (url only). */
export interface LinkData extends FwLink {
  /** The stored `silfw://` URL when it is not the one the writer would rebuild. */
  url?: string;
}

/** Text in one writing system with one set of properties; the unit of FieldWorks rich text. */
export interface Run {
  text: string;
  /** The resolved writing-system id; never "default". */
  ws: string;
  props?: Props;
  link?: LinkData;
  /** Picture GUID: the run is one U+FFFC. */
  picture?: string;
  /** Raw FieldWorks object data (external links carry U+0004 + address). */
  objData?: string;
}

/** A FieldWorks paragraph as the conformance fixtures spell it. */
export interface Paragraph {
  style: string;
  props?: Props;
  runs?: Run[];
  /** The writing system of an empty paragraph. */
  typingWs?: string;
}

/** 1-based line and column in UTF-16 code units, end exclusive; the fixtures' spelling of a range. */
export interface SourceRange {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

/** An LSP-shaped range: zero-based line and character in UTF-16 code units, end exclusive. */
export interface LspRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

export type Severity = "error" | "warning" | "suggestion";

/** LSP severities: 1 error, 2 warning, 3 information, 4 hint. */
export const lspSeverity: Record<Severity, 1 | 2 | 4> = { error: 1, warning: 2, suggestion: 4 };

export interface Finding {
  id: string;
  severity: Severity;
  message: string;
  range: LspRange;
  /** The one exact replacement of the observed text. */
  fix?: string;
  choices?: string[];
  nearest?: string[];
}

export interface WritingSystem {
  lang: string;
  dir: "ltr" | "rtl";
  font: string;
}

export interface FrontMatter {
  fwmd: number;
  analysis?: string;
  vernacular?: string;
  writingSystems: Record<string, WritingSystem>;
}

export interface Item {
  runs: Run[];
  typingWs?: string;
}

/** A paragraph inside a styled div. */
export interface DivParagraph extends Item {}

export type Cell = Run[];

export interface Range0 {
  /** Source offsets in UTF-16 units, end exclusive. */
  start: number;
  end: number;
}

interface BlockBase {
  range?: Range0;
}

export interface ParagraphBlock extends BlockBase, Item {
  kind: "paragraph";
}
export interface HeadingBlock extends BlockBase, Item {
  kind: "heading";
  level: 1 | 2 | 3;
  /** A Guide section's own guid (from a whole-Guide export), the anchor its links resolve to. */
  guid?: string;
  parent?: string;
  position?: number;
}
export interface ListBlock extends BlockBase {
  kind: "list";
  ordered: boolean;
  items: Item[];
}
export interface QuoteBlock extends BlockBase, Item {
  kind: "quote";
}
export interface DivBlock extends BlockBase {
  kind: "div";
  /** The paragraph style (`custom-style=`), "Normal" when the div carries only properties. */
  style: string;
  props: Props;
  paragraphs: DivParagraph[];
}
export interface TableBlock extends BlockBase {
  kind: "table";
  header: Cell[];
  rows: Cell[][];
}
export interface InterlinearLine {
  label: string;
  runs: Run[];
}
/** `::: {.interlinear}` with its labelled lines (ADR 0005 D10 in Motif). */
export interface InterlinearBlock extends BlockBase {
  kind: "interlinear";
  lines: InterlinearLine[];
}
export type FenceKind = "motif-query" | "motif-claim" | "motif-show";
export interface FenceEntry {
  key: string;
  value: string;
}
/** A `motif-query`, `motif-claim` or `motif-show` fenced block as an ordered key:value record. */
export interface FenceBlock extends BlockBase {
  kind: "fence";
  fence: FenceKind;
  /** Lines in order; a line that is not `key: value` has an empty key and keeps its text as the value. */
  entries: FenceEntry[];
}

export type Block =
  | ParagraphBlock
  | HeadingBlock
  | ListBlock
  | QuoteBlock
  | DivBlock
  | TableBlock
  | InterlinearBlock
  | FenceBlock;

export interface FwmdDocument {
  frontMatter: FrontMatter | null;
  /** The defaults in force: the file's front matter wins over the host's. */
  analysis: string;
  vernacular: string;
  blocks: Block[];
  findings: Finding[];
}

/** What the host knows about the project; every part is optional. */
export interface ProjectObject {
  guid: string;
  path?: string;
  tool?: string;
  name?: string;
  example?: boolean;
  deleted?: boolean;
  kind?: "picture";
  file?: string;
  caption?: string;
}
export interface Project {
  analysis: string;
  vernacular: string;
  writingSystems: Record<string, WritingSystem>;
  tableStyles?: { header: string; row: string };
  styles?: { paragraph?: string[]; character?: string[] };
  objects?: ProjectObject[];
}

export interface ParseOptions {
  /** Defaults for text with no front matter. */
  analysis?: string;
  vernacular?: string;
  project?: Project;
  /** Names of the table styles; none means a pipe table is unsupported. */
  tableStyles?: { header: string; row: string };
  /** "inline": one paragraph of inline text, block syntax is a finding. */
  mode?: "document" | "inline";
  unknownGuids?: "rebind";
  linkBase?: string;
  projectName?: string;
  /**
   * Whether run text is normalised to NFD, the form FieldWorks stores (default true). A host that edits a file in
   * place passes false so the text keeps the form its author wrote.
   */
  normalize?: boolean;
}

export interface WriteOptions {
  analysis?: string;
  vernacular?: string;
  project?: Project;
  writeFrontMatter?: boolean;
  tableStyles?: { header: string; row: string };
  linkForm?: "A" | "B" | "C" | "D" | "E";
  linkBase?: string;
  projectName?: string;
  mode?: "document" | "inline";
}
