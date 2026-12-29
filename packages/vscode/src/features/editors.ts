import type { FwmdApi, LiveDecorationRange, LiveEditor } from "@fwmd/editor/vscode-api";
import * as vscode from "vscode";

/**
 * What a feature may ask of an editor. A `vscode.TextEditor` is one as it stands; FieldWorks Markdown's Rich editor
 * is one too (`live`), which has `revealRange` through `Editors.reveal` and (on FWMD 0.8.0+) inline decorations
 * through `Editors.setLiveDecorations`.
 */
export interface EditorView {
  readonly document: vscode.TextDocument;
  readonly selection: vscode.Selection;
  readonly selections: readonly vscode.Selection[];
  readonly visibleRanges: readonly vscode.Range[];
  readonly viewColumn: vscode.ViewColumn | undefined;
  /** Set for a Rich editor. */
  readonly live?: true;
  /** The document version a Rich editor's positions fit. */
  readonly documentVersion?: number;
}

const LIVE_MEMBERS = [
  "getActiveLiveEditor",
  "visibleLiveEditors",
  "revealRange",
  "onDidChangeVisibleLiveEditors",
  "onDidChangeActiveLiveEditor",
  "onDidChangeLiveEditorSelection",
  "onDidChangeLiveEditorVisibleRanges",
] as const;

/** The members of FwmdApi that follow and drive the Rich editor. FWMD 0.2.0 has none; `setDecorations` (0.8.0+) stays optional. */
type LiveApi = Pick<FwmdApi, (typeof LIVE_MEMBERS)[number]> &
  Partial<Pick<FwmdApi, "setDecorations">>;

const viewOf = (e: LiveEditor): EditorView => ({
  live: true,
  document: e.document,
  documentVersion: e.documentVersion,
  selection: e.selection,
  selections: [e.selection],
  visibleRanges: e.visibleRanges,
  viewColumn: e.viewColumn,
});

const keyOf = (e: LiveEditor): string => `${e.viewColumn} ${e.document.uri.toString()}`;

const both = (a: vscode.Disposable, b: vscode.Disposable): vscode.Disposable => ({
  dispose() {
    a.dispose();
    b.dispose();
  },
});

/**
 * The one answer to "which editor is active, where is the caret, what is visible" (vern#569), for text editors and,
 * once `attach` is given an `FwmdApi` that has them, FieldWorks Markdown's Rich editors. VS Code reports no active
 * editor while a Rich editor has the focus, so a text editor, when there is one, is the active one.
 */
export class Editors implements vscode.Disposable {
  #api: LiveApi | undefined;
  #subs: vscode.Disposable[] = [];
  #seen = new Set<string>();
  readonly #active = new vscode.EventEmitter<EditorView | undefined>();
  readonly #selection = new vscode.EventEmitter<EditorView>();
  readonly #ranges = new vscode.EventEmitter<EditorView>();
  readonly #visible = new vscode.EventEmitter<void>();

  /** Starts following FWMD's Rich editors. Nothing happens for an FWMD without them (0.2.0), or the same one again. */
  attach(api: unknown): void {
    if (typeof api !== "object" || api === null || !LIVE_MEMBERS.every((m) => m in api)) return;
    if (api === this.#api) return;
    this.detach();
    const live = api as LiveApi;
    this.#api = live;
    this.#subs = [
      live.onDidChangeVisibleLiveEditors(() => this.#visibleChanged()),
      live.onDidChangeActiveLiveEditor((e) => {
        // A text editor taking over fires VS Code's own event.
        if (!vscode.window.activeTextEditor) this.#active.fire(e && viewOf(e));
      }),
      live.onDidChangeLiveEditorSelection((e) => this.#selection.fire(viewOf(e))),
      live.onDidChangeLiveEditorVisibleRanges((e) => this.#ranges.fire(viewOf(e))),
    ];
    // Editors that loaded before Vern looked.
    this.#visibleChanged();
    if (!vscode.window.activeTextEditor && live.getActiveLiveEditor())
      this.#active.fire(this.active());
  }

  detach(): void {
    if (!this.#api) return;
    for (const s of this.#subs) s.dispose();
    this.#subs = [];
    this.#api = undefined;
    this.#seen.clear();
    this.#visible.fire();
  }

  #visibleChanged(): void {
    const now = this.#api?.visibleLiveEditors ?? [];
    const fresh = now.filter((e) => !this.#seen.has(keyOf(e)));
    this.#seen = new Set(now.map(keyOf));
    this.#visible.fire();
    // As a text editor that appears does: what it shows is new.
    for (const e of fresh) this.#ranges.fire(viewOf(e));
  }

  active(): EditorView | undefined {
    const text = vscode.window.activeTextEditor;
    if (text) return text;
    const live = this.#api?.getActiveLiveEditor();
    return live && viewOf(live);
  }

  /** Whether the view is the one `active` answers with. */
  isActive(view: EditorView): boolean {
    const a = this.active();
    return (
      a !== undefined &&
      a.live === view.live &&
      a.viewColumn === view.viewColumn &&
      a.document.uri.toString() === view.document.uri.toString()
    );
  }

  /** The visible Rich editors. */
  live(): EditorView[] {
    return (this.#api?.visibleLiveEditors ?? []).map(viewOf);
  }

  /** Selects and scrolls to `range` in a Rich editor of the file; false when none shows it. */
  async reveal(uri: vscode.Uri, range: vscode.Range): Promise<boolean> {
    try {
      return (await this.#api?.revealRange(uri, range)) ?? false;
    } catch {
      return false;
    }
  }

  /** Whether the attached FieldWorks Markdown supports inline decorations in Rich editors (0.8.0+). */
  hasLiveDecorations(): boolean {
    return typeof this.#api?.setDecorations === "function";
  }

  /**
   * Sets inline decorations in any Rich editor showing `uri`, scoped to `owner`.
   * No-op when not attached or on older FieldWorks Markdown without `setDecorations`.
   */
  setLiveDecorations(
    uri: vscode.Uri | string,
    owner: string,
    ranges: readonly LiveDecorationRange[],
  ): void {
    const fn = this.#api?.setDecorations;
    if (typeof fn !== "function") return;
    try {
      fn.call(this.#api, uri, owner, ranges);
    } catch {
      // Defensive against dispose/extension races in FWMD.
    }
  }

  /** Another editor, or none, became the active one. */
  onDidChangeActive(listener: (view: EditorView | undefined) => void): vscode.Disposable {
    return both(
      vscode.window.onDidChangeActiveTextEditor((e) => listener(e ?? this.active())),
      this.#active.event(listener),
    );
  }

  /** A caret or selection moved, in any visible editor. */
  onDidChangeSelection(
    listener: (view: EditorView, selections: readonly vscode.Selection[]) => void,
  ): vscode.Disposable {
    return both(
      vscode.window.onDidChangeTextEditorSelection((e) => listener(e.textEditor, e.selections)),
      this.#selection.event((v) => listener(v, v.selections)),
    );
  }

  onDidChangeVisibleRanges(listener: (view: EditorView) => void): vscode.Disposable {
    return both(
      vscode.window.onDidChangeTextEditorVisibleRanges((e) => listener(e.textEditor)),
      this.#ranges.event(listener),
    );
  }

  /** The set of visible editors changed. */
  onDidChangeVisible(listener: () => void): vscode.Disposable {
    return both(
      vscode.window.onDidChangeVisibleTextEditors(() => listener()),
      this.#visible.event(listener),
    );
  }

  dispose(): void {
    for (const s of this.#subs) s.dispose();
    this.#subs = [];
    this.#api = undefined;
    for (const e of [this.#active, this.#selection, this.#ranges, this.#visible]) e.dispose();
  }
}
