import { randomBytes } from "node:crypto";
import { type Api, createRpcServer, type Handlers, sampleAnalysis } from "@vern/ui/host";
import * as vscode from "vscode";
import { webviewHtml } from "./html.ts";
import { defaultProjectsFolder, listProjects } from "./projects.ts";

const PROJECT_KEY = "vern.project";

/** What the integration test can observe. */
export interface VernApi {
  getProject(): string | undefined;
  /** Methods the webview has called, in order. */
  readonly rpcCalls: readonly (keyof Api)[];
}

export function activate(context: vscode.ExtensionContext): VernApi {
  const rpcCalls: (keyof Api)[] = [];
  const state = context.workspaceState;

  context.subscriptions.push(
    // `vern.pickProject` takes an optional `{ path }` so tests can skip the QuickPick.
    vscode.commands.registerCommand("vern.pickProject", async (arg?: { path?: string }) => {
      if (arg?.path) {
        await state.update(PROJECT_KEY, arg.path);
        return arg.path;
      }
      const cfg = vscode.workspace.getConfiguration("vern");
      const folder =
        cfg.get<string>("projectsFolder") || defaultProjectsFolder(process.platform, process.env);
      const projects = await listProjects(folder);
      if (projects.length === 0) {
        void vscode.window.showWarningMessage(`Vern: no .fwdata projects under "${folder}".`);
        return undefined;
      }
      const current = state.get<string>(PROJECT_KEY);
      const pick = await vscode.window.showQuickPick(
        projects.map((p) => ({
          label: p.name,
          description: p.path === current ? "current" : undefined,
          detail: p.path,
        })),
        { placeHolder: "Pick a FieldWorks project (read only)" },
      );
      if (!pick?.detail) return undefined;
      await state.update(PROJECT_KEY, pick.detail);
      return pick.detail;
    }),
    vscode.commands.registerCommand("vern.showAnalysis", () => showAnalysis(context, rpcCalls)),
  );

  return { getProject: () => state.get<string>(PROJECT_KEY), rpcCalls };
}

function showAnalysis(context: vscode.ExtensionContext, rpcCalls: (keyof Api)[]): void {
  const dist = vscode.Uri.joinPath(context.extensionUri, "dist", "webview");
  const panel = vscode.window.createWebviewPanel(
    "vern.analysis",
    "Vern: Analysis",
    vscode.ViewColumn.Beside,
    {
      enableScripts: true,
      localResourceRoots: [dist],
    },
  );
  const handlers: Handlers = {
    "analysis.sample": () => {
      rpcCalls.push("analysis.sample");
      return sampleAnalysis;
    },
  };
  const serve = createRpcServer(handlers, (m) => void panel.webview.postMessage(m));
  panel.webview.onDidReceiveMessage(serve, undefined, context.subscriptions);
  panel.webview.html = webviewHtml({
    nonce: randomBytes(16).toString("base64"),
    cspSource: panel.webview.cspSource,
    scriptUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.js")).toString(),
    styleUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.css")).toString(),
  });
}

export function deactivate(): void {}
