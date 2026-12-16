// The one file that connects OpenDocuments to VS Code (#468): text-document events in, and what the editors show
// (visible ranges, selections, the shown tabs) as `look`. A feature never subscribes to these itself.
import * as vscode from "vscode";
import type { ShownDocuments } from "./features/shown-documents.ts";
import type { EditorLook, Look, OpenDocuments } from "./open-documents.ts";

/** What the editors show of `doc` now. A shown document with no text editor (the live Guide editor) has no editors. */
export function lookOf(doc: vscode.TextDocument, shown: ShownDocuments): Look {
  const active = vscode.window.activeTextEditor;
  const editors: EditorLook[] = shown.textEditors(doc).map((e) => ({
    active: e === active,
    visible: e.visibleRanges.map((r) => [doc.offsetAt(r.start), doc.offsetAt(r.end)] as const),
    carets: e.selections.map((sel) => doc.offsetAt(sel.active)),
  }));
  return { shown: shown.isShown(doc), editors };
}

/** Feeds `docs` with every document `accept` says it serves, until disposed. */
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
        e.contentChanges.map((c) => ({
          start: c.range.start,
          end: c.range.end,
          text: c.text,
          offset: c.rangeOffset,
          length: c.rangeLength,
        })),
      );
      refresh(e.document);
    }),
    vscode.window.onDidChangeTextEditorVisibleRanges((e) => refresh(e.textEditor.document)),
    vscode.window.onDidChangeTextEditorSelection((e) => refresh(e.textEditor.document)),
    vscode.window.onDidChangeActiveTextEditor(refreshAll),
    shown.onDidChangeShown(refreshAll),
    shown.onDidChangeEditors(refreshAll),
  );
}
