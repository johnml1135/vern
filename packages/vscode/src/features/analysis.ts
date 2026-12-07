import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import type { PanGlossEngine, WordAnalysis } from "@vern/engine";
import {
  type Api,
  createRpcServer,
  type Handlers,
  type PanelState,
  type SelectionState,
} from "@vern/ui/host";
import * as vscode from "vscode";
import { AnalysisController } from "../analysis-controller.ts";
import { hoverMarkdown, md } from "../hover-text.ts";
import { webviewHtml } from "../html.ts";
import type { ProjectSession } from "../project-session.ts";
import { inVernSpan, selectedWords, WORD } from "./vern-spans.ts";

/** What the feature needs from the extension. */
export interface AnalysisDeps {
  /** The engine loaded on the open project's copy; may prompt the user to pick a project. */
  ensureEngine(): Promise<PanGlossEngine | undefined>;
  session: ProjectSession;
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
    grammarKey,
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
  /** A `.fw.md` file is vernacular only inside `.v` spans; other matched documents entirely. */
  const isVernAt = (doc: vscode.TextDocument, pos: vscode.Position) =>
    !doc.fileName.endsWith(".fw.md") || inVernSpan(doc.lineAt(pos.line).text, pos.character);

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
    const dist = vscode.Uri.joinPath(context.extensionUri, "dist", "webview");
    const p = vscode.window.createWebviewPanel(
      "vern.analysis",
      "Vern: Analysis",
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [dist], retainContextWhenHidden: true },
    );
    const handlers: Handlers = {
      "analysis.current": () => {
        deps.rpcCalls.push("analysis.current");
        return state();
      },
      "entry.get": ({ id }) => {
        deps.rpcCalls.push("entry.get");
        return session.index?.entry(id);
      },
      "link.copy": async ({ link }) => {
        deps.rpcCalls.push("link.copy");
        await vscode.env.clipboard.writeText(link);
        return null;
      },
      "analysis.show": async ({ word }) => {
        deps.rpcCalls.push("analysis.show");
        await controller.showNow(word);
        return null;
      },
    };
    const serve = createRpcServer(handlers, (m) => void p.webview.postMessage(m));
    p.webview.onDidReceiveMessage(serve, undefined, context.subscriptions);
    p.onDidDispose(() => (panel = undefined), undefined, context.subscriptions);
    p.webview.html = webviewHtml({
      nonce: randomBytes(16).toString("base64"),
      cspSource: p.webview.cspSource,
      scriptUri: p.webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.js")).toString(),
      styleUri: p.webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.css")).toString(),
    });
    panel = p;
    return p;
  }

  function wordAtCursor(): string | undefined {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return undefined;
    const sel = editor.selection;
    if (!sel.isEmpty) return selectionWords(editor.document, sel)[0];
    const range = editor.document.getWordRangeAtPosition(sel.active, WORD);
    return range ? editor.document.getText(range) : undefined;
  }

  /** The unique vernacular words in a range; `.fw.md` files count only words inside `.v` spans. */
  function selectionWords(doc: vscode.TextDocument, range: vscode.Range): string[] {
    const lines = [];
    for (let l = range.start.line; l <= range.end.line; l++) {
      const text = doc.lineAt(l).text;
      lines.push({
        text,
        from: l === range.start.line ? range.start.character : 0,
        to: l === range.end.line ? range.end.character : text.length,
      });
    }
    return [...new Set(selectedWords(lines, doc.fileName.endsWith(".fw.md")))];
  }

  async function showAnalysis(arg?: { word?: string }): Promise<void> {
    if (!arg?.word) {
      const editor = vscode.window.activeTextEditor;
      if (editor && !editor.selection.isEmpty && isVernDoc(editor.document)) {
        await showWords(selectionWords(editor.document, editor.selection), "selection");
        return;
      }
    }
    const word = arg?.word ?? wordAtCursor();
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
    const last = doc.lineAt(Math.max(0, doc.lineCount - 1));
    await showWords(
      selectionWords(doc, new vscode.Range(0, 0, last.lineNumber, last.text.length)),
      "document",
    );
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
  function follow(editor: vscode.TextEditor | undefined): void {
    if (!panel || !editor || !hasProject() || !isVernDoc(editor.document)) return;
    syncGrammar();
    const doc = editor.document;
    const sel = editor.selection;
    if (sel.isEmpty) {
      if (!isVernAt(doc, sel.active)) return;
      const range = doc.getWordRangeAtPosition(sel.active, WORD);
      if (range) controller.cursor(doc.getText(range));
      return;
    }
    const words = selectionWords(doc, sel);
    if (words.length === 0) return;
    if (words.length === 1) controller.cursor(words[0]);
    else void controller.selection(words);
  }

  let hover: vscode.Disposable | undefined;
  function registerHover(): void {
    hover?.dispose();
    hover = vscode.languages.registerHoverProvider(selector(), {
      async provideHover(doc, pos, token) {
        if (!hasProject() || !isVernAt(doc, pos)) return undefined;
        const range = doc.getWordRangeAtPosition(pos, WORD);
        if (!range) return undefined;
        syncGrammar();
        const word = doc.getText(range);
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
