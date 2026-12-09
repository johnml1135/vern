import { basename } from "node:path";
import {
  type PanGlossEngine,
  type RawWord,
  vernacularFilter,
  type WordAnalysis,
  type WordsOptions,
  wordAtOffset,
  wordsOfText,
} from "@vern/engine";
import type { Api, Handlers, PanelState, SelectionState } from "@vern/ui/host";
import * as vscode from "vscode";
import { AnalysisController } from "../analysis-controller.ts";
import { loadCodeExtractors } from "../code-extractors.ts";
import { hoverMarkdown, md } from "../hover-text.ts";
import type { LanguageHost } from "../language-host.ts";
import { LatestOnly } from "../latest-only.ts";
import type { ProjectSession } from "../project-session.ts";
import { openWebviewPanel } from "../webview-panel.ts";

/** What the feature needs from the extension. */
export interface AnalysisDeps {
  /** The engine loaded on the open project's copy; may prompt the user to pick a project. */
  ensureEngine(): Promise<PanGlossEngine | undefined>;
  session: ProjectSession;
  /** Language per span: what counts as vernacular is what search counts. */
  languages: LanguageHost;
  /** The same, for work the user did not ask for (hover, cursor follow): a failure is logged, never shown. */
  quietEngine(): Promise<PanGlossEngine | undefined>;
  /** A line for the Vern output channel. */
  log(line: string): void;
  /** Webview method names in call order, for the integration test. */
  rpcCalls: (keyof Api)[];
}

export interface AnalysisFeature {
  /** The last full analysis the panel or a command produced. */
  lastAnalysis(): WordAnalysis | undefined;
  /** The word list of the last selection or whole-document run. */
  lastSelection(): SelectionState | undefined;
  /** Forget every computed result: the engine or its settings changed. */
  invalidate(): void;
}

const SELECTOR_KEY = "analysis.documentSelector";
const OPEN = "vern.showAnalysis";
const OPEN_DOCUMENT = "vern.showDocumentAnalysis";

/** The analysis panel (#9), its entry card (#10) and the vernacular hover. */
export function register(context: vscode.ExtensionContext, deps: AnalysisDeps): AnalysisFeature {
  const { session } = deps;
  let panel: vscode.WebviewPanel | undefined;
  let last: WordAnalysis | undefined;
  let seenKey: string | undefined;

  const grammarKey = () => session.project?.cachedPath;
  const hasProject = () => grammarKey() !== undefined && session.index !== undefined;

  const controller = new AnalysisController({
    // Cursor and hover work stays quiet when no project is open: no warning popups.
    analyzer: async () => (hasProject() ? await deps.ensureEngine() : undefined),
    onChange: () => {
      const a = controller.state.analysis;
      if (a && a.detail === "full") last = a;
      void panel?.webview.postMessage({ type: "vern.changed" });
    },
  });
  context.subscriptions.push({ dispose: () => controller.dispose() });

  /** A different project or a reload makes the old results wrong; drop them before use. */
  function syncGrammar(): void {
    const key = grammarKey();
    if (key !== seenKey) {
      const first = seenKey === undefined;
      seenKey = key;
      if (!first) controller.invalidate();
    }
  }

  function selector(): vscode.DocumentSelector {
    return (
      vscode.workspace.getConfiguration("vern").get<vscode.DocumentFilter[]>(SELECTOR_KEY) ?? []
    );
  }
  const isVernDoc = (doc: vscode.TextDocument) => vscode.languages.match(selector(), doc) > 0;

  // The words of a document are search's words (extractors, language resolution, `segment`).
  const code = loadCodeExtractors(context.extensionPath);
  /**
   * What reading words needs. `quiet` (hover, cursor follow: nothing the user asked for) never
   * pops up an error; the failure goes to the output channel and there are no words.
   */
  async function wordsOptions(
    quiet: boolean,
    signal?: AbortSignal,
  ): Promise<WordsOptions | undefined> {
    const engine = await (quiet ? deps.quietEngine() : deps.ensureEngine());
    if (!engine) return undefined;
    let sources: Awaited<ReturnType<LanguageHost["sourcesResolver"]>>;
    try {
      sources = await deps.languages.sourcesResolver();
    } catch (e) {
      const message = `Vern: cannot read the language settings: ${e instanceof Error ? e.message : String(e)}`;
      if (quiet) deps.log(message);
      else void vscode.window.showErrorMessage(message);
      return undefined;
    }
    const vern = session.index
      ?.ws()
      .filter((w) => w.kind === "vern")
      .map((w) => w.id);
    return {
      segmenter: engine,
      code,
      ...(signal ? { signal } : {}),
      ...(vern?.length && sources
        ? { vernacular: vernacularFilter(vern, (f) => sources({ path: f.path, text: f.text })) }
        : {}),
    };
  }
  const sourceOf = (doc: vscode.TextDocument) => ({
    path: doc.uri.fsPath,
    text: doc.getText(),
    languageId: doc.languageId,
  });
  const rangeOf = (doc: vscode.TextDocument, w: RawWord) =>
    new vscode.Range(doc.positionAt(w.start), doc.positionAt(w.end));

  /** The vernacular word under `pos`, with its range; undefined where there is none or it cannot be read. */
  async function wordAt(
    doc: vscode.TextDocument,
    pos: vscode.Position,
    how: { quiet: boolean; signal?: AbortSignal } = { quiet: false },
  ): Promise<{ word: string; range: vscode.Range } | undefined> {
    const opts = await wordsOptions(how.quiet, how.signal);
    if (!opts) return undefined;
    const r = await wordAtOffset(sourceOf(doc), doc.offsetAt(pos), opts);
    return r.ok && r.value ? { word: r.value.text, range: rangeOf(doc, r.value) } : undefined;
  }

  /** The unique vernacular words in a range (the whole document by default). */
  async function selectionWords(
    doc: vscode.TextDocument,
    range?: vscode.Range,
    how: { quiet: boolean; signal?: AbortSignal } = { quiet: false },
  ): Promise<string[]> {
    const opts = await wordsOptions(how.quiet, how.signal);
    if (!opts) return [];
    const r = await wordsOfText(sourceOf(doc), {
      ...opts,
      ...(range ? { range: [doc.offsetAt(range.start), doc.offsetAt(range.end)] as const } : {}),
    });
    if (!r.ok) {
      // A cancelled read is not a failure; a quiet one is logged, not shown.
      if (how.signal?.aborted) return [];
      if (how.quiet) deps.log(`Vern: ${r.error.message}`);
      else void vscode.window.showErrorMessage(`Vern: ${r.error.message}`);
      return [];
    }
    return [...new Set(r.value.map((w) => w.text))];
  }

  function state(): PanelState {
    syncGrammar();
    const c = controller.state;
    const project = session.project ? basename(session.project.sourcePath, ".fwdata") : undefined;
    return {
      ...(project ? { project } : {}),
      ws: session.index?.ws() ?? [],
      ...(c.analysis ? { analysis: c.analysis } : {}),
      ...(c.selection ? { selection: c.selection } : {}),
      ...(c.busy ? { busy: true } : {}),
      ...(c.message ? { message: c.message } : {}),
    };
  }

  function openPanel(): vscode.WebviewPanel {
    if (panel) {
      panel.reveal(vscode.ViewColumn.Beside, true);
      return panel;
    }
    const handlers: Handlers = {
      "analysis.current": () => {
        return state();
      },
      "entry.get": ({ id }) => {
        return session.index?.entry(id);
      },
      "link.copy": async ({ link }) => {
        await vscode.env.clipboard.writeText(link);
        return null;
      },
      "analysis.show": async ({ word }) => {
        await controller.showNow(word);
        return null;
      },
    };
    const p = openWebviewPanel(context, {
      viewType: "vern.analysis",
      title: "Vern: Analysis",
      dir: "webview",
      script: "webview",
      handlers,
      onCall: (m) => deps.rpcCalls.push(m as keyof Api),
      onDispose: () => (panel = undefined),
    });
    panel = p;
    return p;
  }

  async function wordAtCursor(): Promise<string | undefined> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return undefined;
    const sel = editor.selection;
    if (!sel.isEmpty) return (await selectionWords(editor.document, sel))[0];
    return (await wordAt(editor.document, sel.active))?.word;
  }

  async function showAnalysis(arg?: { word?: string }): Promise<void> {
    if (!arg?.word) {
      const editor = vscode.window.activeTextEditor;
      if (editor && !editor.selection.isEmpty && isVernDoc(editor.document)) {
        await showWords(await selectionWords(editor.document, editor.selection), "selection");
        return;
      }
    }
    const word = arg?.word ?? (await wordAtCursor());
    if (!word) {
      void vscode.window.showInformationMessage("Vern: put the cursor in a word.");
      return;
    }
    if (!hasProject()) {
      void vscode.window.showWarningMessage("Vern: pick a FieldWorks project first.");
      return;
    }
    syncGrammar();
    // Computed before the panel opens, so the page's first request already has the answer.
    await controller.showNow(word);
    openPanel();
  }

  /** Every word of the active document in a plain parse (L1). */
  async function showDocumentAnalysis(): Promise<void> {
    const doc = vscode.window.activeTextEditor?.document;
    if (!doc) {
      void vscode.window.showInformationMessage("Vern: open a document first.");
      return;
    }
    if (!isVernDoc(doc)) {
      void vscode.window.showInformationMessage(
        "Vern: this is not a vernacular document (see vern.analysis.documentSelector).",
      );
      return;
    }
    await showWords(await selectionWords(doc), "document");
  }

  async function showWords(words: string[], scope: "selection" | "document"): Promise<void> {
    if (!hasProject()) {
      void vscode.window.showWarningMessage("Vern: pick a FieldWorks project first.");
      return;
    }
    if (words.length === 0) {
      void vscode.window.showInformationMessage("Vern: no vernacular words there.");
      return;
    }
    syncGrammar();
    openPanel();
    if (words.length === 1 && scope === "selection") await controller.showNow(words[0] as string);
    else await controller.selection(words, { scope });
  }

  /** Cursor or selection moved in a vernacular document while the panel is open. */
  /** A caret that moves faster than a read finishes: only the last move is read, the earlier ones aborted. */
  const followLatest = new LatestOnly(150);

  /** Caret or selection moved: after a pause, read the word or words there and show them. */
  function follow(editor: vscode.TextEditor | undefined): void {
    followLatest.cancel();
    if (!panel || !editor || !hasProject() || !isVernDoc(editor.document)) return;
    followLatest.run((signal) => followNow(editor, signal));
  }

  async function followNow(editor: vscode.TextEditor, signal: AbortSignal): Promise<void> {
    if (!panel || !hasProject()) return;
    syncGrammar();
    const doc = editor.document;
    const sel = editor.selection;
    const how = { quiet: true, signal };
    if (sel.isEmpty) {
      const hit = await wordAt(doc, sel.active, how);
      if (hit && !signal.aborted) controller.cursor(hit.word);
      return;
    }
    const words = await selectionWords(doc, sel, how);
    if (signal.aborted || words.length === 0) return;
    if (words.length === 1) controller.cursor(words[0]);
    else void controller.selection(words);
  }

  let hover: vscode.Disposable | undefined;
  function registerHover(): void {
    hover?.dispose();
    hover = vscode.languages.registerHoverProvider(selector(), {
      async provideHover(doc, pos, token) {
        if (!hasProject()) return undefined;
        syncGrammar();
        const run = new AbortController();
        token.onCancellationRequested(() => run.abort());
        const hit = await wordAt(doc, pos, { quiet: true, signal: run.signal });
        if (!hit || token.isCancellationRequested) return undefined;
        const { word, range } = hit;
        const r = await controller.lookup(word, "full").catch((e: unknown) => ({
          ok: false as const,
          error: { message: e instanceof Error ? e.message : String(e) },
        }));
        if (!r || token.isCancellationRequested) return undefined;
        if (!r.ok)
          return new vscode.Hover(new vscode.MarkdownString(`Vern: ${md(r.error.message)}`), range);
        const a = r.value;
        const index = session.index;
        const open = `command:${OPEN}?${encodeURIComponent(JSON.stringify([{ word }]))}`;
        const text = new vscode.MarkdownString(
          hoverMarkdown(a, (id) => index?.entry(id), index?.ws() ?? [], open),
        );
        text.isTrusted = { enabledCommands: [OPEN] };
        return new vscode.Hover(text, range);
      },
    });
  }
  registerHover();

  context.subscriptions.push(
    { dispose: () => hover?.dispose() },
    { dispose: () => followLatest.cancel() },
    vscode.commands.registerCommand(OPEN, showAnalysis),
    vscode.commands.registerCommand(OPEN_DOCUMENT, showDocumentAnalysis),
    vscode.window.onDidChangeTextEditorSelection((e) => follow(e.textEditor)),
    vscode.window.onDidChangeActiveTextEditor((e) => follow(e)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(`vern.${SELECTOR_KEY}`)) registerHover();
    }),
  );

  return {
    lastAnalysis: () => last,
    lastSelection: () => controller.state.selection,
    invalidate: () => controller.invalidate(),
  };
}
