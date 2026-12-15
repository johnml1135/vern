import { GUIDE_EXTENSION, isFwmdFile } from "@vern/fwmd";
import type { CodeLanguage } from "./code.ts";
import { jsonExtractor } from "./json.ts";
import { fwmdExtractor, markdownExtractor } from "./markdown.ts";
import { officeTextExtractor } from "./office.ts";
import { plainTextExtractor } from "./plain.ts";
import type { Extractor } from "./types.ts";
import { usfmExtractor } from "./usfm.ts";
import { resxExtractor, tmxExtractor, xliffExtractor, xmlExtractor } from "./xml.ts";

/** How a format is read: a ready extractor, or a code language whose grammar the caller loads on first use. */
export type Reader = { extractor: Extractor } | { code: CodeLanguage };

interface Format {
  extensions: string[];
  /** VS Code language ids that select this format when the file name does not. */
  languageIds?: string[];
  /** Prose or scripture a Writer writes: spell check reads it by default. Data and code files are read by Words and Search only. */
  prose?: true;
  reader: Reader;
}

/** The one table of readable formats: extension and language id to reader. */
const FORMATS: Format[] = [
  {
    extensions: [GUIDE_EXTENSION],
    languageIds: ["fwmd"],
    prose: true,
    reader: { extractor: fwmdExtractor },
  },
  {
    extensions: [".md", ".markdown"],
    languageIds: ["markdown"],
    prose: true,
    reader: { extractor: markdownExtractor },
  },
  {
    extensions: [".txt"],
    languageIds: ["plaintext"],
    prose: true,
    reader: { extractor: plainTextExtractor },
  },
  // Word and OpenDocument drafts, read-only (#231): not text documents in the editor, so spell check, hover and the
  // analysis panel never see them (no `prose`); Search, Words and the Word Report read them through `readSourceText`.
  { extensions: [".docx", ".odt"], reader: { extractor: officeTextExtractor } },
  { extensions: [".usfm", ".sfm"], prose: true, reader: { extractor: usfmExtractor } },
  { extensions: [".json"], languageIds: ["json"], reader: { extractor: jsonExtractor } },
  { extensions: [".xml"], languageIds: ["xml"], reader: { extractor: xmlExtractor } },
  { extensions: [".xlf", ".xliff"], reader: { extractor: xliffExtractor } },
  { extensions: [".tmx"], reader: { extractor: tmxExtractor } },
  { extensions: [".resx"], reader: { extractor: resxExtractor } },
  { extensions: [".ts"], languageIds: ["typescript"], reader: { code: "typescript" } },
  { extensions: [".js"], languageIds: ["javascript"], reader: { code: "javascript" } },
  { extensions: [".py"], languageIds: ["python"], reader: { code: "python" } },
  { extensions: [".cs"], languageIds: ["csharp"], reader: { code: "csharp" } },
  { extensions: [".rs"], languageIds: ["rust"], reader: { code: "rust" } },
];

/** The bare extensions (`md`, not `.md`) of every readable format, for a host's file glob. */
export const SEARCHABLE_EXTENSIONS: readonly string[] = [
  ...new Set(FORMATS.flatMap((f) => f.extensions.map((e) => e.slice(e.lastIndexOf(".") + 1)))),
];

/** A VS Code document filter: a language id, or a glob pattern. */
export interface DocumentFilterSpec {
  language?: string;
  pattern?: string;
}

const PROSE = FORMATS.filter((f) => f.prose);

/**
 * The prose and scripture Vern checks by default, as VS Code document filters: every language id and extension of the
 * `prose` formats in `FORMATS` (plain text, Markdown, FWMD, USFM). Data and code files (JSON, XML, source code) are not
 * in it: Words and Search read them, but a Writer's squiggles belong in prose (#224). It is the default of
 * `vern.analysis.documentSelector` (spell check, hover, the analysis panel), from this one table. `vscode/package.json`
 * holds a copy a test compares with this.
 */
export const PROSE_DOCUMENT_SELECTOR: readonly DocumentFilterSpec[] = [
  ...new Set(PROSE.flatMap((f) => f.languageIds ?? [])),
]
  .map((language): DocumentFilterSpec => ({ language }))
  .concat(
    [...new Set(PROSE.flatMap((f) => f.extensions))].map(
      (e): DocumentFilterSpec => ({ pattern: `**/*${e}` }),
    ),
  );

/**
 * File names that are never read although their extension has a reader. A Guide working copy's sidecar
 * (`<name>.fw.md.json`, host-written bookkeeping: project path, GUIDs, hashes) is JSON, not the user's text (#252). It
 * stays beside its working copy (decisions L14) and is skipped here, in the one table every reader goes through.
 */
const NOT_TEXT = [`${GUIDE_EXTENSION}.json`];

/**
 * The reader for a file: by the longest matching extension, else by language id; none for a name in `NOT_TEXT`. A
 * `.md` file whose front matter says `fwmd: 1` is FWMD whatever its name (R-L1-13): pass `text` to see it.
 */
export function formatFor(path: string, languageId?: string, text?: string): Reader | undefined {
  const p = path.toLowerCase();
  if (NOT_TEXT.some((n) => p.endsWith(n))) return undefined;
  if (text !== undefined && isFwmdFile(path, text)) return { extractor: fwmdExtractor };
  let best: { len: number; reader: Reader } | undefined;
  for (const f of FORMATS)
    for (const e of f.extensions)
      if (p.endsWith(e) && (!best || e.length > best.len))
        best = { len: e.length, reader: f.reader };
  if (best) return best.reader;
  return languageId ? FORMATS.find((f) => f.languageIds?.includes(languageId))?.reader : undefined;
}

/** Whether a file of this name (or language id) has a reader. */
export function isSearchable(path: string, languageId?: string): boolean {
  return formatFor(path, languageId) !== undefined;
}
