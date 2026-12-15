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
  /**
   * The BCP 47 tag of the run, as the author wrote it (FWMD R-L1-11), or "" when the text is in no declared
   * language (FWMD L1: unmarked text). `.v` and `.a` runs carry the front matter's `vernacular` / `analysis` tag.
   */
  ws: string;
  /** How the language was written, so a rewrite keeps the author's spelling: `.v`, `.a`, or (absent) `lang=`. */
  via?: "v" | "a";
  /** An explicit `dir=` on the span; it beats every other direction source (FWMD R-L1-9). */
  dir?: "ltr" | "rtl";
  /** Attributes FWMD and Motif do not define, kept verbatim (`key=value`, `.class`, `#id`) and written back as they were. */
  extraAttrs?: string[];
  props?: Props;
  link?: LinkData;
  /** Picture GUID: the run is one U+FFFC. */
  picture?: string;
  /**
   * A picture with no `guid=`: a new picture, written `![caption](file)`. The run is one U+FFFC; the file is the
   * destination as written (a path, relative to the file the text is in, or absolute), the caption its alt text.
   */
  newPicture?: { file: string; caption: string };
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
  /** How that writing system was written (`.v`, `.a`); absent for `lang=`. */
  typingVia?: "v" | "a";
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

/** One `writing-systems:` entry (FWMD L1); the key is the BCP 47 tag, so the entry has no `lang`. */
export interface WritingSystem {
  name?: string;
  font?: string;
  keyboard?: string;
  direction?: "ltr" | "rtl";
}

export interface FrontMatter {
  fwmd: number;
  analysis?: string;
  vernacular?: string;
  /** Keyed by the tag as authored; look a tag up with `findWritingSystem` (keys match case-insensitively). */
  writingSystems?: Record<string, WritingSystem>;
  /** Front-matter keys FWMD does not define, as raw lines; they survive a rewrite byte for byte. */
  extra?: string[];
}

export interface Item {
  runs: Run[];
  typingWs?: string;
  /** How an empty paragraph's language was written (`.v` or `.a`); absent for `lang=`. */
  typingVia?: "v" | "a";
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
/** A list item: one paragraph, then any gloss fences that follow it (FWMD allows a gloss in a list item). */
export interface ListItem extends Item {
  glosses?: GlossBlock[];
}
export interface ListBlock extends BlockBase {
  kind: "list";
  ordered: boolean;
  items: ListItem[];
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
  /** `lang=` (or the tag `.v` / `.a` stands for) on the div; its runs carry it as `ws` (FWMD R-L1-1, R-L1-3). */
  lang?: string;
  /** `.v` or `.a` when the div was written with the class (absent: `lang=`). */
  via?: "v" | "a";
  /** An explicit `dir=` on the div (FWMD R-L1-9). */
  dir?: "ltr" | "rtl";
  /** Attributes FWMD and Motif do not define, kept verbatim. */
  extraAttrs?: string[];
}
export interface TableBlock extends BlockBase {
  kind: "table";
  header: Cell[];
  rows: Cell[][];
}
/** One tier line of a gloss fence: `\tx-seh  text` (FWMD R-L2-1). */
export interface GlossLine {
  /** The two letters after the backslash; "" for a line that starts with no marker (its whole text is `text`). */
  marker: string;
  /** The tag after the marker as written, or absent when the line has none (the default of its type applies, R-L2-3). */
  tag?: string;
  /** The white space between the marker and the text as the author wrote it; the writer reuses it. */
  pad?: string;
  text: string;
}
/** A ```` ```{.gloss #id} ```` fence with its tier lines (FWMD L2). */
export interface GlossBlock extends BlockBase {
  kind: "gloss";
  id?: string;
  lines: GlossLine[];
}
/** `::: {.example #id}`: gloss blocks grouped under one number, with whatever else the author put in (R-L2-10). */
export interface ExampleBlock extends BlockBase {
  kind: "example";
  id?: string;
  children: (GlossBlock | ParagraphBlock)[];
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
  | GlossBlock
  | ExampleBlock
  | FenceBlock;

/**
 * Where one item's inline text sits in the source, and where each of its runs came from (#325). The offsets are into
 * `SourceMap.text`, end exclusive. A run's extent is the top-level construct it came from (a bare stretch, a span with
 * its attributes, an emphasis, a link with its attribute block); runs of one nested span share it, and runs the reader
 * merged span the extents of the pieces they merged. The writer copies the extent of every run an edit did not touch.
 */
export interface ItemSource {
  start: number;
  end: number;
  /** One `[start, end]` per run of the item as the reader built it. */
  extents: [number, number][];
  /** A table cell only: what lies between its pipes, which is written whole when its runs cannot be spliced. */
  cell?: [number, number];
}

/**
 * What the reader saw, so the writer can give back every byte that was not edited through the model: the text, the
 * front matter's extent, and for each top-level construct its source range, how many blocks it made and what they were.
 */
export interface SourceMap {
  /** The text the offsets are into: line ends are `\n`, the byte order mark is gone. */
  text: string;
  /** The line end the file used and whether it began with a byte order mark; the writer puts both back. */
  eol: "\n" | "\r\n";
  bom: boolean;
  /** The front matter's end: `text.slice(0, frontMatterEnd)` is it, with its last newline. */
  frontMatterEnd: number;
  /** The front matter as the reader built it (JSON), to tell whether it was edited. */
  frontMatterJson: string;
  segments: { start: number; end: number; blocks: string[]; items: (ItemSource | null)[] }[];
  /** Each link written `[(2)](#id)` to an example id: the id and the link's source range. */
  exampleRefs: { id: string; start: number; end: number }[];
}

export interface FwmdDocument {
  frontMatter: FrontMatter | null;
  /** Present on a document the reader made; absent on one built by a host. */
  source?: SourceMap;
  /** The tags `.a` and `.v` stand for: the file's front matter wins over the host's; "" when none is declared. */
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
/** A FieldWorks project's writing system as the host reads it: keyed by the project's id, with the tag as `lang`. */
export interface ProjectWritingSystem {
  lang: string;
  dir: "ltr" | "rtl";
  font: string;
}

export interface Project {
  /** Writing-system ids of the project (keys of `writingSystems`); a file's own front matter wins over them. */
  analysis: string;
  vernacular: string;
  writingSystems: Record<string, ProjectWritingSystem>;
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
  /** Write every block from the model, ignoring what the reader saw (`canonicalize` does). */
  canonical?: boolean;
}

/** The entry of a tag in a `writing-systems` map; keys and tags match case-insensitively (FWMD R-L1-11). */
export function findWritingSystem(
  map: Record<string, WritingSystem> | undefined,
  tag: string,
): WritingSystem | undefined {
  if (!map) return undefined;
  const want = tag.toLowerCase();
  for (const [k, v] of Object.entries(map)) if (k.toLowerCase() === want) return v;
  return undefined;
}

/** FWMD R-L1-2: a language of 2-3 letters or `x`, then subtags of 1-8 letters or digits. */
export const isLangTag = (tag: string): boolean =>
  /^(?:[A-Za-z]{2,3}|[xX])(?:-[A-Za-z0-9]{1,8})*$/.test(tag);

/** The BCP 47 tag of one of a project's writing systems (its id when the host lists no entry). */
export const projectTag = (project: Project | undefined, id: string | undefined): string =>
  id === undefined ? "" : (project?.writingSystems[id]?.lang ?? id);
