// The one file that connects OpenDocuments to VS Code (#468): text-document events in, what the editors show
// as `look`, and a line-range `TextSource` adapter that never calls bare `doc.getText()`.
import type { TextSource } from "@vern/extract";
import * as vscode from "vscode";
import type { ShownDocuments } from "./features/shown-documents.ts";
import type { Look, OpenDocuments } from "./open-documents.ts";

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
  const active = vscode.window.activeTextEditor;
  const editors = shown.textEditors?.(doc) ?? [];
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
    vscode.window.onDidChangeActiveTextEditor(refreshAll),
    shown.onDidChangeShown(refreshAll),
    shown.onDidChangeEditors(refreshAll),
  );
}
