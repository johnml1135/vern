import * as vscode from "vscode";
import { shownIn, type TabGroupView, type TabInputView } from "../shown-documents.ts";

const inputOf = (input: unknown): TabInputView => {
  if (input instanceof vscode.TabInputText) return { kind: "text", uri: input.uri.toString() };
  if (input instanceof vscode.TabInputTextDiff)
    return {
      kind: "diff",
      original: input.original.toString(),
      modified: input.modified.toString(),
    };
  if (input instanceof vscode.TabInputCustom)
    return { kind: "custom", uri: input.uri.toString(), viewType: input.viewType };
  return { kind: "other" };
};

const groupsNow = (): TabGroupView[] =>
  vscode.window.tabGroups.all.map((g) => ({
    tabs: g.tabs.map((t) => ({ input: inputOf(t.input), isActive: t.isActive })),
  }));

/**
 * The one answer to "is this document shown", for spell, the language lens and the Guide checks: a document in the
 * active tab of an editor group, held by a text editor, a diff or the live Guide editor. Only a text editor has
 * ranges to read first and decorations to paint (`textEditors`); a document shown without one is read whole.
 */
export class ShownDocuments implements vscode.Disposable {
  readonly #shownChanged = new vscode.EventEmitter<void>();
  readonly #editorsChanged = new vscode.EventEmitter<void>();
  readonly #subscriptions: vscode.Disposable[];
  #key: string;

  /** Fires once when the set of shown documents changes (a tab switch is one change, not one per source event). */
  readonly onDidChangeShown: vscode.Event<void> = this.#shownChanged.event;
  /** Fires when the visible text editors change: a text editor appears after its tab does, and the lens paints on it. */
  readonly onDidChangeEditors: vscode.Event<void> = this.#editorsChanged.event;

  constructor() {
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
      vscode.window.onDidChangeVisibleTextEditors(() => {
        check();
        this.#editorsChanged.fire();
      }),
    ];
  }

  #snapshot(): string {
    return JSON.stringify([...shownIn(groupsNow())].sort());
  }

  isShown(doc: vscode.TextDocument): boolean {
    return shownIn(groupsNow()).has(doc.uri.toString());
  }

  /** Open documents that are shown. */
  documents(): vscode.TextDocument[] {
    const uris = shownIn(groupsNow());
    return vscode.workspace.textDocuments.filter((d) => !d.isClosed && uris.has(d.uri.toString()));
  }

  /** The visible text editors showing the document: none when only the live Guide editor holds it. */
  textEditors(doc: vscode.TextDocument): vscode.TextEditor[] {
    const key = doc.uri.toString();
    return vscode.window.visibleTextEditors.filter((e) => e.document.uri.toString() === key);
  }

  dispose(): void {
    for (const s of this.#subscriptions) s.dispose();
  }
}
