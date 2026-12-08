import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type EngineState, ServeEngine, type WordAnalysis } from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import type { Api, SelectionState } from "@vern/ui/host";
import * as vscode from "vscode";
import { type AnalysisFeature, register as registerAnalysis } from "./features/analysis.ts";
import { type GuideApi, register as registerGuide } from "./features/guide.ts";
import { parsePin, resolvePangloss } from "./pangloss-resolve.ts";
import { ProjectSession } from "./project-session.ts";
import { defaultProjectsFolder, listProjects } from "./projects.ts";
import { statusView } from "./status.ts";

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
  engineState(): EngineState;
  /** The last analysis `vern.showAnalysis` produced. */
  lastAnalysis(): WordAnalysis | undefined;
  /** The word list a selection or the whole-document command produced. */
  lastSelection(): SelectionState | undefined;
  /** The Grammar Guide viewer, drafting and editor (features/guide.ts). */
  readonly guide: GuideApi;
}

export function activate(context: vscode.ExtensionContext): VernApi {
  const rpcCalls: (keyof Api)[] = [];
  const state = context.workspaceState;
  const output = vscode.window.createOutputChannel("Vern");
  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusItem.command = "vern.pickProject";
  let engine: ServeEngine | undefined;
  // The in-flight creation, so two quick commands share one engine instead of leaking one.
  let engineStarting: Promise<ServeEngine | undefined> | undefined;
  let analysis: AnalysisFeature | undefined;

  // A reload swaps the cached copy; the engine restarts on the new one at the next analysis.
  const session = new ProjectSession(
    context.globalStorageUri.fsPath,
    { repositoryDir: repositoryDir() },
    () => {
      void releaseEngine();
      projectChanged.fire();
    },
  );
  context.subscriptions.push(session);

  const projectChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(projectChanged);
  const project = () => state.get<string>(PROJECT_KEY);
  const engineState = (): EngineState => engine?.state ?? { kind: "idle" };
  const render = () => {
    const v = statusView(engineState(), project());
    statusItem.text = v.text;
    statusItem.tooltip = v.tooltip;
    statusItem.show();
  };
  render();

  /** Stops the resident `pangloss serve`; the next analysis starts it again. */
  async function releaseEngine(): Promise<void> {
    if (engine && engine.state.kind !== "idle") await engine.dispose();
    render();
  }

  /** Resolves the binary once and builds the engine. It does not load a project. */
  function getEngine(): Promise<ServeEngine | undefined> {
    engineStarting ??= createEngine().then((e) => {
      if (!e) engineStarting = undefined; // let the next call retry a failed download
      return e;
    });
    return engineStarting;
  }

  async function createEngine(): Promise<ServeEngine | undefined> {
    const cfg = vscode.workspace.getConfiguration("vern");
    const resolved = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Vern: preparing PanGloss",
        cancellable: true,
      },
      (progress, token) => {
        let shown = 0;
        const abort = new AbortController();
        token.onCancellationRequested(() => abort.abort(new Error("cancelled")));
        return resolvePangloss({
          pin: parsePin(
            readFileSync(join(context.extensionPath, "dist", "pangloss.pin.json"), "utf8"),
          ),
          platform: process.platform,
          arch: process.arch,
          storageDir: context.globalStorageUri.fsPath,
          bundledDir: join(context.extensionPath, "dist", "bin"),
          override: cfg.get<string>("pangloss.path"),
          signal: abort.signal,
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
    const e = new ServeEngine({
      command: resolved.path,
      guess: cfg.get<boolean>("pangloss.guess") === true,
      onLog: (line) => output.appendLine(line),
    });
    e.onStateChange(render);
    engine = e;
    return e;
  }

  /** The engine, loaded on the open project's cached copy (L17), never on the source. */
  async function ensureEngine(): Promise<ServeEngine | undefined> {
    await restoring;
    const cached = session.project?.cachedPath;
    if (!cached) {
      void vscode.window.showWarningMessage("Vern: pick a FieldWorks project first.");
      return undefined;
    }
    const e = await getEngine();
    if (!e) return undefined;
    const s = e.state;
    if (s.kind === "idle" || s.kind === "error" || s.project !== cached) {
      const r = await e.loadProject(cached);
      if (!r.ok) {
        void vscode.window.showErrorMessage(`Vern: ${r.error.message}`);
        return undefined;
      }
    }
    return e;
  }

  context.subscriptions.push(
    output,
    statusItem,
    { dispose: () => void engine?.dispose() },
    // `vern.pickProject` takes an optional `{ path }` so tests can skip the QuickPick.
    vscode.commands.registerCommand("vern.pickProject", async (arg?: { path?: string }) => {
      const pick = await pickProject(arg);
      if (!pick || !(await openPicked(pick))) return undefined;
      await releaseEngine();
      projectChanged.fire();
      return pick;
    }),
    vscode.commands.registerCommand("vern.reloadProject", async () => {
      if (!session.project) {
        void vscode.window.showWarningMessage("Vern: no project is open. Run Pick Project first.");
        return;
      }
      await session.reload();
    }),
  );

  // A changed binary or guess setting takes effect at the next analysis, on a fresh engine.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("vern.pangloss")) return;
      const old = engine;
      engine = undefined;
      engineStarting = undefined;
      analysis?.invalidate();
      void old?.dispose().then(render);
    }),
  );

  analysis = registerAnalysis(context, { ensureEngine, session, rpcCalls });

  // Restore the last project quietly; a failure shows once and the user can pick again.
  const lastPick = project();
  const restoring: Promise<unknown> = lastPick ? session.open(lastPick) : Promise.resolve();

  async function openPicked(path: string): Promise<boolean> {
    if (!(await session.open(path))) return false;
    await state.update(PROJECT_KEY, path);
    return true;
  }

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
    const cur = project();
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

  const guide = registerGuide(context, {
    index: () => session.index,
    projectPath: project,
    onProjectChanged: projectChanged.event,
  });

  return {
    guide,
    getProject: project,
    getIndex: () => session.index,
    get reloadPending() {
      return session.reloadPending;
    },
    checkForChanges: () => session.checkForChanges(),
    rpcCalls,
    engineState,
    lastAnalysis: () => analysis?.lastAnalysis(),
    lastSelection: () => analysis?.lastSelection(),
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

export function deactivate(): void {}
