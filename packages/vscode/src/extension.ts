import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { ProjectIndex } from "@vern/fieldworks";
import { type Api, createRpcServer, type Handlers, sampleAnalysis } from "@vern/ui/host";
import * as vscode from "vscode";
import { webviewHtml } from "./html.ts";
import { ProjectSession } from "./project-session.ts";
import { defaultProjectsFolder, listProjects } from "./projects.ts";

const PROJECT_KEY = "vern.project";

/** What the integration test can observe. */
export interface VernApi {
  getProject(): string | undefined;
  /** The index of the open project, undefined until one is opened. */
  getIndex(): ProjectIndex | undefined;
  /** True while a changed project is waiting for the user to press Reload. */
  readonly reloadPending: boolean;
  /** Runs the mtime check now instead of waiting for the poll. */
  checkForChanges(): Promise<void>;
  /** Methods the webview has called, in order. */
  readonly rpcCalls: readonly (keyof Api)[];
}

export function activate(context: vscode.ExtensionContext): VernApi {
  const rpcCalls: (keyof Api)[] = [];
  const state = context.workspaceState;
  const session = new ProjectSession(context.globalStorageUri.fsPath, {
    repositoryDir: repositoryDir(),
  });
  context.subscriptions.push(session);

  context.subscriptions.push(
    // `vern.pickProject` takes an optional `{ path }` so tests can skip the QuickPick.
    vscode.commands.registerCommand("vern.pickProject", async (arg?: { path?: string }) => {
      if (arg?.path) {
        return (await openPicked(arg.path)) ? arg.path : undefined;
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
      return (await openPicked(pick.detail)) ? pick.detail : undefined;
    }),
    vscode.commands.registerCommand("vern.reloadProject", async () => {
      if (!session.project) {
        void vscode.window.showWarningMessage("Vern: no project is open. Run Pick Project first.");
        return;
      }
      await session.reload();
    }),
    vscode.commands.registerCommand("vern.showAnalysis", () => showAnalysis(context, rpcCalls)),
  );

  // Restore the last project quietly; a failure shows once and the user can pick again.
  const last = state.get<string>(PROJECT_KEY);
  if (last) void session.open(last);

  async function openPicked(path: string): Promise<boolean> {
    if (!(await session.open(path))) return false;
    await state.update(PROJECT_KEY, path);
    return true;
  }

  return {
    getProject: () => state.get<string>(PROJECT_KEY),
    getIndex: () => session.index,
    get reloadPending() {
      return session.reloadPending;
    },
    checkForChanges: () => session.checkForChanges(),
    rpcCalls,
  };
}

/** ProgramData's WritingSystemRepository, where it exists (Windows, or WSL via /mnt/c). */
function repositoryDir(): string | undefined {
  if (process.platform === "win32") {
    return join(process.env.ProgramData ?? "C:\\ProgramData", "SIL", "WritingSystemRepository");
  }
  return process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP
    ? "/mnt/c/ProgramData/SIL/WritingSystemRepository"
    : undefined;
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
