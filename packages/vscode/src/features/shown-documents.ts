import * as vscode from "vscode";
import { shownIn, type TabGroupView, type TabInputView } from "../shown-documents.ts";
import { Editors, type EditorView } from "./editors.ts";

const inputOf = (input: unknown): TabInputView => {
  if (input instanceof vscode.TabInputText) return { kind: "text", uri: input.uri.toString() };
  if (input instanceof vscode.TabInputTextDiff)
    return {
      kind: "diff",
      original: input.original.toString(),
      modified: input.modified.toString(),
    };
  return { kind: "other" };
};

const groupsNow = (): TabGroupView[] =>
  vscode.window.tabGroups.all.map((g) => ({
    tabs: g.tabs.map((t) => ({ input: inputOf(t.input), isActive: t.isActive })),
  }));

/**
 * The one answer to "is this document shown", for spell and the language lens: a document in the
 * active tab of an editor group, held by a text editor or a diff, or in a visible Rich editor. A text or Rich editor
 * has ranges to read first (`views`); `textEditors` returns only plain text editors (Rich editors receive live
 * decorations through `editors.setLiveDecorations` on FWMD 0.8.0+). A document shown without either is read whole.
 */
export class ShownDocuments implements vscode.Disposable {
  readonly #shownChanged = new vscode.EventEmitter<void>();
  readonly #editorsChanged = new vscode.EventEmitter<void>();
  readonly #subscriptions: vscode.Disposable[];
  #key: string;

  /** Fires once when the set of shown documents changes (a tab switch is one change, not one per source event). */
  readonly onDidChangeShown: vscode.Event<void> = this.#shownChanged.event;
  /** Fires when the visible editors change: a text editor appears after its tab does, and the lens paints on it. */
  readonly onDidChangeEditors: vscode.Event<void> = this.#editorsChanged.event;

  readonly editors: Editors;

  constructor(editors = new Editors()) {
    this.editors = editors;
    this.#key = this.#snapshot();
    const check = () => {
      const key = this.#snapshot();
      if (key === this.#key) return;
      this.#key = key;
      this.#shownChanged.fire();
    };
    this.#subscriptions = [
      this.#shownChanged,
      this.#editorsChanged,
      vscode.window.tabGroups.onDidChangeTabs(check),
      vscode.window.tabGroups.onDidChangeTabGroups(check),
      editors.onDidChangeVisible(() => {
        check();
        this.#editorsChanged.fire();
      }),
    ];
  }

  #uris(): ReadonlySet<string> {
    const uris = new Set(shownIn(groupsNow()));
    for (const e of this.editors.live()) uris.add(e.document.uri.toString());
    return uris;
  }

  #snapshot(): string {
    return JSON.stringify([...this.#uris()].sort());
  }

  isShown(doc: vscode.TextDocument): boolean {
    return this.#uris().has(doc.uri.toString());
  }

  /** Open documents that are shown. */
  documents(): vscode.TextDocument[] {
    const uris = this.#uris();
    return vscode.workspace.textDocuments.filter((d) => !d.isClosed && uris.has(d.uri.toString()));
  }

  /** The visible text editors showing the document: none when only a diff holds it. */
  textEditors(doc: vscode.TextDocument): vscode.TextEditor[] {
    const key = doc.uri.toString();
    return vscode.window.visibleTextEditors.filter((e) => e.document.uri.toString() === key);
  }

  /** The editors with lines on screen showing the document. */
  views(doc: vscode.TextDocument): EditorView[] {
    const key = doc.uri.toString();
    return [
      ...this.textEditors(doc),
      ...this.editors
        .live()
        .filter((e) => e.visibleRanges.length > 0 && e.document.uri.toString() === key),
    ];
  }

  dispose(): void {
    for (const s of this.#subscriptions) s.dispose();
  }
}
