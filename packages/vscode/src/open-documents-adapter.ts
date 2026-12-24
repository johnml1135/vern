// The one file that connects OpenDocuments to VS Code (#468): text-document events in, what the editors show
// as `look`, and a line-range `TextSource` adapter that never calls bare `doc.getText()`.
import {
  type BlockFormat,
  type BlockOutline,
  type BlockReading,
  blockFormatOf,
  type CodeExtractors,
  type Extractor,
  formatFor,
  RANGE_CHARS,
  type SlicePriority,
  type TextSource,
} from "@vern/extract";
import * as vscode from "vscode";
import type { EditorView } from "./features/editors.ts";
import type { ShownDocuments } from "./features/shown-documents.ts";
import type { Doc, LineRange, Look, OpenDocuments } from "./open-documents.ts";
import { VISIBLE_MARGIN_LINES } from "./open-documents.ts";

const FORMAT_HEAD_LINES = 200;

/** Reads up to the first 200 lines / `RANGE_CHARS` to detect Markdown vs FWMD front matter without reading the body. */
export function headForFormat(source: TextSource): string {
  if (source.length === 0 || source.lineCount === 0) return "";
  // A YAML front-matter opener (`---`) on line 0 cannot exceed RANGE_CHARS; skip giant single lines.
  if (source.offsetAt(1) > RANGE_CHARS) return "";
  const cap = Math.min(RANGE_CHARS, source.length);
  let to = Math.min(FORMAT_HEAD_LINES, source.lineCount, source.lineAt(cap) + 1);
  if (to > 1 && source.offsetAt(to) > RANGE_CHARS) to--;
  return source.text(0, to);
}

/** Resolves the `BlockFormat` (and any Markdown format-detection head read) for `doc` without reading the full file. */
export async function documentBlockFormat(
  doc: Pick<vscode.TextDocument, "uri" | "languageId">,
  source: TextSource,
  code: CodeExtractors,
): Promise<{ format: BlockFormat; head: string | undefined } | undefined> {
  const lower = doc.uri.fsPath.toLowerCase();
  const head =
    lower.endsWith(".md") || lower.endsWith(".markdown") ? headForFormat(source) : undefined;
  const reader = formatFor(doc.uri.fsPath, doc.languageId, head);
  if (!reader) return undefined;
  let extractor: Extractor;
  if ("extractor" in reader) {
    extractor = reader.extractor;
  } else {
    try {
      extractor = await code.get(reader.code);
    } catch {
      return undefined;
    }
  }
  return { format: blockFormatOf(extractor), head };
}

/** Prepared snapshot of a document's block outline, front-matter head, and scheduler-backed block reader. */
export interface PreparedDocumentBlocks {
  readonly rec: Doc<vscode.TextDocument>;
  readonly version: number;
  readonly source: TextSource;
  readonly outline: BlockOutline;
  readonly headText: string;
  isCurrent(signal?: AbortSignal): boolean;
  visibleBlocks(editors: readonly EditorView[], margin?: number): number[];
  caretBlocks(editor: EditorView | undefined): number[];
  readBlock(
    idx: number,
    options?: { signal?: AbortSignal; checkAnyway?: boolean; priority?: SlicePriority },
  ): Promise<BlockReading | undefined>;
}

/**
 * Prepares a document for block reading through `openDocs` (lazy `TextSource`, format detection,
 * cached `BlockOutline` scanned on the shared `SliceScheduler`, and `headText`), returning `undefined`
 * if the format is unsupported, the document changed/closed, or `signal` aborted.
 */
export async function prepareDocumentBlocks(
  openDocs: OpenDocuments<vscode.TextDocument>,
  doc: vscode.TextDocument,
  code: CodeExtractors,
  options: { signal?: AbortSignal; priority?: SlicePriority } = {},
): Promise<PreparedDocumentBlocks | undefined> {
  if (options.signal?.aborted || doc.isClosed) return undefined;
  const rec = openDocs.ensure(doc);
  if (!rec) return undefined;
  const startVersion = doc.version;
  const isCurrent = (extra?: AbortSignal) =>
    !extra?.aborted && !options.signal?.aborted && rec.isCurrent(startVersion);
  const source = rec.source();
  const fmt = await documentBlockFormat(doc, source, code);
  if (!fmt || !isCurrent()) return undefined;
  const outline = await rec.outline(fmt.format, options.signal, options.priority);
  if (!outline || !isCurrent()) return undefined;
  const headText = rec.headText(outline, fmt.head);
  return {
    rec,
    version: startVersion,
    source,
    outline,
    headText,
    isCurrent,
    visibleBlocks(editors, margin = VISIBLE_MARGIN_LINES) {
      const ranges: LineRange[] = editors.flatMap((e) =>
        (e.visibleRanges ?? []).map((r) => ({ start: r.start.line, end: r.end.line })),
      );
      return rec.visibleBlocks(outline, ranges, margin);
    },
    caretBlocks(editor) {
      if (!editor) return [];
      return (editor.selections ?? [])
        .map((s) => outline.indexAt(doc.offsetAt(s.active)))
        .filter((idx) => idx >= 0);
    },
    readBlock(idx, readOpts) {
      return rec.readBlock(outline, idx, readOpts);
    },
  };
}

/**
 * Line-range `TextSource` over a `vscode.TextDocument`: caches `length` for this snapshot, clamps
 * `offsetAt` and `lineAt` to `[0, length]`, and reads lines `[from, to)` via `doc.getText(Range)`.
 */
export function textSourceOf(doc: vscode.TextDocument): TextSource {
  const lineCount = doc.lineCount;
  const length = lineCount === 0 ? 0 : doc.offsetAt(doc.lineAt(lineCount - 1).range.end);
  return {
    length,
    lineCount,
    offsetAt(line) {
      if (line <= 0) return 0;
      if (line >= lineCount) return length;
      return doc.offsetAt(new vscode.Position(line, 0));
    },
    lineAt(offset) {
      if (lineCount === 0) return 0;
      const clamped = Math.max(0, Math.min(offset, length));
      return doc.positionAt(clamped).line;
    },
    text(from, to) {
      const a = Math.max(0, from);
      const b = Math.min(lineCount, to);
      if (b <= a) return "";
      const end = b < lineCount ? new vscode.Position(b, 0) : doc.lineAt(lineCount - 1).range.end;
      return doc.getText(new vscode.Range(new vscode.Position(a, 0), end));
    },
  };
}

/** What the editors show of `doc` now: shown in a tab (a text editor or diff), typed in, visible lines and carets. */
export function lookOf(doc: vscode.TextDocument, shown: ShownDocuments): Look {
  const active = shown.editors.active();
  const editors = shown.views(doc);
  const visible = editors.flatMap((e) =>
    (e.visibleRanges ?? []).map((r) => ({ start: r.start.line, end: r.end.line })),
  );
  const carets = editors.flatMap((e) =>
    (e.selections ?? []).map((s) => ({ start: s.active.line, end: s.active.line })),
  );
  return {
    shown: shown.isShown(doc),
    active: active?.document === doc,
    ...(visible.length > 0 ? { visible } : {}),
    ...(carets.length > 0 ? { carets } : {}),
  };
}

/** Feeds `docs` with every document `accept` says it serves, until disposed. Strictly passive until `outline()` or `source()` is called. */
export function connectOpenDocuments(
  docs: OpenDocuments<vscode.TextDocument>,
  shown: ShownDocuments,
  accept: (doc: vscode.TextDocument) => boolean,
): vscode.Disposable {
  const refresh = (doc: vscode.TextDocument) => {
    if (!doc.isClosed && accept(doc)) docs.look(doc.uri.toString(), lookOf(doc, shown));
  };
  const refreshAll = () => {
    for (const d of vscode.workspace.textDocuments) refresh(d);
  };
  const open = (doc: vscode.TextDocument) => {
    if (doc.isClosed || !accept(doc)) return;
    docs.open(doc);
    refresh(doc);
  };
  for (const d of vscode.workspace.textDocuments) open(d);
  return vscode.Disposable.from(
    vscode.workspace.onDidOpenTextDocument(open),
    vscode.workspace.onDidCloseTextDocument((d) => docs.close(d)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length === 0 || e.document.isClosed || !accept(e.document)) return;
      docs.change(
        e.document,
        e.contentChanges.map((c) => ({ start: c.range.start, end: c.range.end, text: c.text })),
      );
      refresh(e.document);
    }),
    shown.editors.onDidChangeActive(refreshAll),
    shown.editors.onDidChangeVisibleRanges((e) => refresh(e.document)),
    shown.onDidChangeShown(refreshAll),
    shown.onDidChangeEditors(refreshAll),
  );
}
