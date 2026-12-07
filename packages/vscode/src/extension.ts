import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type EngineState, ServeEngine, type WordAnalysis } from "@vern/engine";
import { type Api, createRpcServer, type Handlers } from "@vern/ui/host";
import * as vscode from "vscode";
import { webviewHtml } from "./html.ts";
import { parsePin, resolvePangloss } from "./pangloss-resolve.ts";
import { defaultProjectsFolder, listProjects } from "./projects.ts";
import { statusView } from "./status.ts";

const PROJECT_KEY = "vern.project";

/** What the integration test can observe. */
export interface VernApi {
  getProject(): string | undefined;
  /** Methods the webview has called, in order. */
  readonly rpcCalls: readonly (keyof Api)[];
  engineState(): EngineState;
  /** The last analysis `vern.showAnalysis` produced. */
  lastAnalysis(): WordAnalysis | undefined;
}

// Letters, marks and digits; the vernacular tokenizer (L9) replaces this.
const WORD = /[\p{L}\p{M}\p{N}]+/u;

export function activate(context: vscode.ExtensionContext): VernApi {
  const rpcCalls: (keyof Api)[] = [];
  const state = context.workspaceState;
  const output = vscode.window.createOutputChannel("Vern");
  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusItem.command = "vern.pickProject";
  let engine: ServeEngine | undefined;
  let last: WordAnalysis | undefined;
  let panel: vscode.WebviewPanel | undefined;
  let current: WordAnalysis | undefined;

  const project = () => state.get<string>(PROJECT_KEY);
  const engineState = (): EngineState => engine?.state ?? { kind: "idle" };
  const render = () => {
    const v = statusView(engineState(), project());
    statusItem.text = v.text;
    statusItem.tooltip = v.tooltip;
    statusItem.show();
  };
  render();

  /** Resolve the binary, start the engine on first use, and load the picked project. */
  async function ensureEngine(): Promise<ServeEngine | undefined> {
    const path = project();
    if (!path) {
      void vscode.window.showWarningMessage("Vern: pick a FieldWorks project first.");
      return undefined;
    }
    if (!engine) {
      const cfg = vscode.workspace.getConfiguration("vern");
      const resolved = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Vern: fetching PanGloss" },
        (progress) => {
          let shown = 0;
          return resolvePangloss({
            pin: parsePin(
              readFileSync(join(context.extensionPath, "dist", "pangloss.pin.json"), "utf8"),
            ),
            platform: process.platform,
            arch: process.arch,
            storageDir: context.globalStorageUri.fsPath,
            override: cfg.get<string>("pangloss.path"),
            onProgress: (got, total) => {
              const pct = total > 0 ? Math.floor((got / total) * 100) : 0;
              progress.report({ increment: pct - shown, message: `${pct}%` });
              shown = pct;
            },
          });
        },
      );
      if (resolved.kind !== "ready") {
        void vscode.window.showErrorMessage(`Vern: ${resolved.message}`);
        return undefined;
      }
      engine = new ServeEngine({
        command: resolved.path,
        guess: cfg.get<boolean>("pangloss.guess") === true,
        onLog: (line) => output.appendLine(line),
      });
      engine.onStateChange(render);
    }
    const s = engine.state;
    if ((s.kind === "idle" || s.kind === "error" || s.project !== path) && s.kind !== "loading") {
      const r = await engine.loadProject(path);
      if (!r.ok) {
        void vscode.window.showErrorMessage(`Vern: ${r.error.message}`);
        return undefined;
      }
    }
    return engine;
  }

  async function showAnalysis(arg?: { word?: string }): Promise<void> {
    const word = arg?.word ?? wordAtCursor();
    if (!word) {
      void vscode.window.showInformationMessage("Vern: put the cursor in a word.");
      return;
    }
    const e = await ensureEngine();
    if (!e) return;
    const r = await e.analyze(word, { detail: "full" });
    if (!r.ok) {
      void vscode.window.showErrorMessage(`Vern: ${r.error.message}`);
      return;
    }
    last = r.value;
    current = r.value;
    if (panel) panel.reveal(vscode.ViewColumn.Beside, true);
    else
      panel = openPanel(
        context,
        rpcCalls,
        () => current,
        () => (panel = undefined),
      );
    // A fresh page makes the webview ask for the new analysis.
    panel.webview.html = html(panel, context);
  }

  context.subscriptions.push(
    output,
    statusItem,
    { dispose: () => void engine?.dispose() },
    // `vern.pickProject` takes an optional `{ path }` so tests can skip the QuickPick.
    vscode.commands.registerCommand("vern.pickProject", async (arg?: { path?: string }) => {
      const pick = await pickProject(arg);
      if (pick) {
        await state.update(PROJECT_KEY, pick);
        // The engine starts again, lazily, on the next analysis.
        if (engine && engine.state.kind !== "idle") await engine.dispose();
        render();
      }
      return pick;
    }),
    vscode.commands.registerCommand("vern.showAnalysis", showAnalysis),
  );

  async function pickProject(arg?: { path?: string }): Promise<string | undefined> {
    if (arg?.path) return arg.path;
    const cfg = vscode.workspace.getConfiguration("vern");
    const folder =
      cfg.get<string>("projectsFolder") || defaultProjectsFolder(process.platform, process.env);
    const projects = await listProjects(folder);
    if (projects.length === 0) {
      void vscode.window.showWarningMessage(`Vern: no .fwdata projects under "${folder}".`);
      return undefined;
    }
    const cur = state.get<string>(PROJECT_KEY);
    const item = await vscode.window.showQuickPick(
      projects.map((p) => ({
        label: p.name,
        description: p.path === cur ? "current" : undefined,
        detail: p.path,
      })),
      { placeHolder: "Pick a FieldWorks project (read only)" },
    );
    return item?.detail;
  }

  return { getProject: project, rpcCalls, engineState, lastAnalysis: () => last };
}

function wordAtCursor(): string | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return undefined;
  const sel = editor.selection;
  if (!sel.isEmpty) return editor.document.getText(sel).trim() || undefined;
  const range = editor.document.getWordRangeAtPosition(sel.active, WORD);
  return range ? editor.document.getText(range) : undefined;
}

function html(panel: vscode.WebviewPanel, context: vscode.ExtensionContext): string {
  const dist = vscode.Uri.joinPath(context.extensionUri, "dist", "webview");
  return webviewHtml({
    nonce: randomBytes(16).toString("base64"),
    cspSource: panel.webview.cspSource,
    scriptUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.js")).toString(),
    styleUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.css")).toString(),
  });
}

function openPanel(
  context: vscode.ExtensionContext,
  rpcCalls: (keyof Api)[],
  analysis: () => WordAnalysis | undefined,
  onDispose: () => void,
): vscode.WebviewPanel {
  const dist = vscode.Uri.joinPath(context.extensionUri, "dist", "webview");
  const panel = vscode.window.createWebviewPanel(
    "vern.analysis",
    "Vern: Analysis",
    vscode.ViewColumn.Beside,
    { enableScripts: true, localResourceRoots: [dist] },
  );
  const handlers: Handlers = {
    "analysis.current": () => {
      rpcCalls.push("analysis.current");
      return analysis();
    },
  };
  const serve = createRpcServer(handlers, (m) => void panel.webview.postMessage(m));
  panel.webview.onDidReceiveMessage(serve, undefined, context.subscriptions);
  panel.onDidDispose(onDispose, undefined, context.subscriptions);
  return panel;
}

export function deactivate(): void {}
