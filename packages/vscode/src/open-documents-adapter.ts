// The one file that connects OpenDocuments to VS Code (#468): text-document events in, and what the editors show
// (the shown tabs, the active editor) as `look`. A feature never subscribes to these itself.
import * as vscode from "vscode";
import type { ShownDocuments } from "./features/shown-documents.ts";
import type { Look, OpenDocuments } from "./open-documents.ts";

/** What the editors show of `doc` now: shown in a tab (a text editor or the live Guide editor), and typed in. */
export function lookOf(doc: vscode.TextDocument, shown: ShownDocuments): Look {
  const active = vscode.window.activeTextEditor;
  return { shown: shown.isShown(doc), active: active?.document === doc };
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
        e.contentChanges.map((c) => ({ start: c.range.start, end: c.range.end, text: c.text })),
      );
      refresh(e.document);
    }),
    vscode.window.onDidChangeActiveTextEditor(refreshAll),
    shown.onDidChangeShown(refreshAll),
    shown.onDidChangeEditors(refreshAll),
  );
}
