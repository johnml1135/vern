import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import {
  CachingEngine,
  CliQueryScreen,
  createRouter,
  EnginePool,
  type EngineRouter,
  type EngineState,
  type PanGlossEngine,
  type Result,
  type RoutedSearchDeps,
  resolveConfig,
  ServeEngine,
  type WordAnalysis,
  type WorkspaceDeps,
} from "@vern/engine";
import { openProject, ProjectIndex } from "@vern/fieldworks";
import type { Api, SearchState, SelectionState } from "@vern/ui/host";
import * as vscode from "vscode";
import { type AnalysisFeature, register as registerAnalysis } from "./features/analysis.ts";
import { type GuideApi, register as registerGuide } from "./features/guide.ts";
import { register as registerRoots } from "./features/roots.ts";
import { register as registerSearch, type SearchFeature } from "./features/search.ts";
import { catalogOf, type GrammarProject, GrammarProjects } from "./grammar-catalog.ts";
import { createLanguageHost, type LanguageHost, nodeFs } from "./language-host.ts";
import { type ProblemSink, reportLoadProblems } from "./load-problems.ts";
import { parsePin, resolvePangloss } from "./pangloss-resolve.ts";
import { PoolHolder } from "./pool-holder.ts";
import { poolOptions } from "./pool-settings.ts";
import { ProjectSession } from "./project-session.ts";
import { defaultProjectsFolder, listProjects } from "./projects.ts";
import { type LoadedState, statusView } from "./status.ts";
import { notifyUnsaved } from "./unsaved-notice.ts";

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
  /** Every project whose serve is resident, least recently used first, with its state. */
  loadedProjects(): readonly LoadedState[];
  /** The status bar's current text. */
  statusText(): string;
  /** The last analysis `vern.showAnalysis` produced. */
  lastAnalysis(): WordAnalysis | undefined;
  /** The word list a selection or the whole-document command produced. */
  lastSelection(): SelectionState | undefined;
  /** The Grammar Guide viewer, drafting and editor (features/guide.ts). */
  readonly guide: GuideApi;
  /** The one language-per-span resolution (language-host.ts); later features reuse it. */
  readonly languages: LanguageHost;
  /** The morpheme search page's state (features/search.ts). */
  searchState(): SearchState;
}

export function activate(context: vscode.ExtensionContext): VernApi {
  const rpcCalls: (keyof Api)[] = [];
  const state = context.workspaceState;
  const output = vscode.window.createOutputChannel("Vern");
  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusItem.command = "vern.pickProject";
  // One serve per project behind the router; built once the binary is resolved, rebuilt when settings change.
  // The holder shares one in-flight creation and drops a pool built for settings that changed meanwhile.
  const poolHolder = new PoolHolder<EnginePool, EngineRouter>(createPool);
  const pool = () => poolHolder.current();
  let analysis: AnalysisFeature | undefined;
  /** The binary `createPool` resolved; the search screen runs it too. */
  let panglossPath: string | undefined;

  // A reload swaps the cached copy; the engine restarts on the new one at the next analysis.
  const indexOptions = { repositoryDir: repositoryDir() };
  const problemSink: ProblemSink = {
    log: (line) => output.appendLine(line),
    warn: (message) => void vscode.window.showWarningMessage(message),
  };
  const session = new ProjectSession(
    context.globalStorageUri.fsPath,
    indexOptions,
    (previousCachedPath) => {
      // The reload made a new cached copy; the serve on the old one is of no further use.
      // An analysis still holding a handle on the old path may start it again; that serve is
      // stopped by idleMinutes or eviction, and the pruned copy makes its load fail once the cache
      // grace period (pruneGraceMs) has passed (a quick restart often still loads), which the user sees
      // as an error on a request they had already superseded. Not worth a retire list in a demo.
      void releaseEngine(previousCachedPath);
      projectChanged.fire();
    },
    (name, problems) => reportLoadProblems(name, problems, problemSink),
  );
  context.subscriptions.push(session);

  const projectChanged = new vscode.EventEmitter<void>();
  const engineReady = new vscode.EventEmitter<void>();
  context.subscriptions.push(projectChanged, engineReady);
  const project = () => state.get<string>(PROJECT_KEY);
  const cachedPath = () => session.project?.cachedPath;
  const engineState = (): EngineState => {
    const cached = cachedPath();
    return (cached && pool()?.stateOf(cached)) || { kind: "idle" };
  };
  const loadedStates = (): LoadedState[] =>
    (pool()?.loaded() ?? []).map((l) => ({
      project: l.project,
      state: pool()?.stateOf(l.project) ?? { kind: "idle" },
    }));
  const render = () => {
    const v = statusView(loadedStates(), project());
    statusItem.text = v.text;
    statusItem.tooltip = v.tooltip;
    statusItem.show();
  };
  render();

  /** Stops one project's serve; the next analysis starts it again. */
  async function releaseEngine(cached: string | undefined): Promise<void> {
    if (cached) await pool()?.release(cached);
    render();
  }

  /** Resolves the binary once and builds the pool and router. It does not start a serve. */
  const getRouter = () => poolHolder.get();

  async function createPool(): Promise<{ pool: EnginePool; router: EngineRouter } | undefined> {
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
    panglossPath = resolved.path;
    // Serve takes limits as flags and no other config; read at pool creation, so a change applies on the next pool.
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const { config } = await resolveConfig(nodeFs, {
      user: process.env.VERN_USER_CONFIG_ROOT ?? homedir(),
      ...(folder ? { workspace: folder } : {}),
    });
    const p = new EnginePool({
      ...poolOptions(cfg.get<number>("engine.maxResident"), cfg.get<number>("engine.idleMinutes")),
      onLog: (line) => output.appendLine(line),
      create: () => {
        const e = new ServeEngine({
          command: resolved.path,
          guess: cfg.get<boolean>("pangloss.guess") === true,
          limits: config.limits,
          onLog: (line) => output.appendLine(line),
        });
        let wasReady = false;
        e.onStateChange((st) => {
          render();
          // The edge into ready for the open project: the Guide preview can now run the checks it had to skip.
          const ready = st.kind === "ready";
          if (ready && !wasReady && st.project === cachedPath()) engineReady.fire();
          wasReady = ready;
        });
        // The one in-session memo of analyses (#74): panel, hover, Guide checks and search share it.
        return new CachingEngine(e);
      },
    });
    return {
      pool: p,
      router: createRouter(p, {
        catalog: () => catalogOf(openGrammar(), extraProjects),
        defaultProject: cachedPath,
      }),
    };
  }

  /** The open project's cached copy and index, as a catalog entry. */
  const openGrammar = () =>
    session.project && session.index
      ? { cachedPath: session.project.cachedPath, index: session.index }
      : undefined;
  /** The projects of `vern.grammarProjects` besides the open one, as of the last search. */
  let extraProjects: GrammarProject[] = [];
  const grammarProjects = new GrammarProjects({
    open: async (source) => {
      const handle = await openProject(source, { cacheDir: context.globalStorageUri.fsPath });
      const index = await ProjectIndex.build(handle.cachedPath, indexOptions);
      reportLoadProblems(basename(source), [...handle.problems, ...index.problems()], problemSink);
      return { handle, index };
    },
    reindex: (cached) => ProjectIndex.build(cached, indexOptions),
    onReplaced: (previous) => void releaseEngine(previous),
    onRemoved: (cached) => void releaseEngine(cached),
    onError: (source, e) =>
      void vscode.window.showErrorMessage(
        `Vern: cannot open grammar project "${source}": ${String(e)}`,
      ),
  });

  /** The engine of one project, loaded on its cached copy (L17), never on the source; or why there is none. */
  async function engineOf(cached: string | undefined): Promise<Result<PanGlossEngine>> {
    if (!cached)
      return {
        ok: false,
        error: { code: "no_project", message: "pick a FieldWorks project first" },
      };
    const route = await getRouter();
    if (!route)
      return {
        ok: false,
        error: { code: "no_binary", message: "the pangloss binary could not be prepared" },
      };
    const e = route({ project: cached });
    const r = await e.loadProject(cached);
    render();
    if (!r.ok) return r;
    return { ok: true, value: e };
  }

  /** The open project's engine. */
  async function engineFor(): Promise<Result<PanGlossEngine>> {
    await restoring;
    return engineOf(cachedPath());
  }

  /** What a routed search needs, or undefined when `vern.grammarProjects` adds no project to the open one. */
  async function routing(): Promise<Omit<RoutedSearchDeps, "sources"> | undefined> {
    await restoring;
    const configured =
      vscode.workspace.getConfiguration("vern").get<string[]>("grammarProjects") ?? [];
    extraProjects = await grammarProjects.sync(configured);
    const catalog = catalogOf(openGrammar(), extraProjects);
    if (catalog.length < 2) return undefined;
    const indexes = new Map<string, ProjectIndex>([
      ...extraProjects.map((p): [string, ProjectIndex] => [p.handle.cachedPath, p.index]),
    ]);
    const openIndex = session.index;
    const open = cachedPath();
    if (open && openIndex) indexes.set(open, openIndex);
    return {
      catalog,
      ...(open ? { defaultProject: open } : {}),
      depsFor: async (project) => {
        const engine = await engineOf(project);
        const lexicon = indexes.get(project);
        if (!engine.ok) return engine;
        if (!lexicon || !panglossPath)
          return {
            ok: false,
            error: { code: "no_project", message: `project ${project} is not open` },
          };
        const screen = new CliQueryScreen({
          command: panglossPath,
          grammar: project,
          guess: vscode.workspace.getConfiguration("vern").get<boolean>("pangloss.guess") === true,
        });
        return { ok: true, value: { screen, engine: engine.value, lexicon } };
      },
    };
  }

  /** `engineFor`, telling the user about a failure with a popup. */
  async function ensureEngine(): Promise<PanGlossEngine | undefined> {
    const r = await engineFor();
    if (r.ok) return r.value;
    // The binary's own failure was already shown while it was prepared.
    if (r.error.code === "no_project")
      void vscode.window.showWarningMessage(`Vern: ${r.error.message}.`);
    else if (r.error.code !== "no_binary")
      void vscode.window.showErrorMessage(`Vern: ${r.error.message}`);
    return undefined;
  }

  context.subscriptions.push(
    output,
    statusItem,
    { dispose: () => void poolHolder.dispose() },
    // `vern.pickProject` takes an optional `{ path }` so tests can skip the QuickPick.
    vscode.commands.registerCommand("vern.pickProject", async (arg?: { path?: string }) => {
      const pick = await pickProject(arg);
      if (!pick || !(await openPicked(pick))) return undefined;
      // The previous project's serve stays resident until idle or evicted, so going back to it is instant.
      render();
      projectChanged.fire();
      notifyUnsaved((m) => vscode.window.showInformationMessage(m));
      return pick;
    }),
    vscode.commands.registerCommand("vern.reloadProject", async () => {
      if (!session.project) {
        void vscode.window.showWarningMessage("Vern: no project is open. Run Pick Project first.");
        return;
      }
      if (await session.reload()) notifyUnsaved((m) => vscode.window.showInformationMessage(m));
    }),
  );

  // A changed binary, guess or pool setting takes effect at the next analysis, on a fresh pool.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("vern.pangloss") && !e.affectsConfiguration("vern.engine"))
        return;
      analysis?.invalidate();
      void poolHolder.reset().then(render);
    }),
  );

  analysis = registerAnalysis(context, { ensureEngine, session, rpcCalls });

  /** The engine on the cached copy, a screen reading that same copy, and the project's lexicon. */
  async function ensureSearch(): Promise<Result<WorkspaceDeps>> {
    const loaded = await engineFor();
    if (!loaded.ok) return loaded;
    const engine = loaded.value;
    const grammar = cachedPath();
    const lexicon = session.index;
    if (!grammar || !lexicon) {
      return {
        ok: false,
        error: { code: "no_project", message: "pick a FieldWorks project first" },
      };
    }
    // engineFor resolved the binary through the pool, so panglossPath is set once it returns an engine.
    if (!panglossPath) {
      return {
        ok: false,
        error: { code: "no_binary", message: "the pangloss binary is not resolved" },
      };
    }
    const screen = new CliQueryScreen({
      command: panglossPath,
      grammar,
      guess: vscode.workspace.getConfiguration("vern").get<boolean>("pangloss.guess") === true,
    });
    return { ok: true, value: { screen, engine, lexicon } };
  }
  const languages = createLanguageHost({
    index: () => session.index,
    folders: () => vscode.workspace.workspaceFolders?.map((f) => f.uri.fsPath) ?? [],
    // Tests point this at an empty directory so a developer's own ~/.pangloss cannot change a result.
    ...(process.env.VERN_USER_CONFIG_ROOT ? { userRoot: process.env.VERN_USER_CONFIG_ROOT } : {}),
  });
  const search: SearchFeature = registerSearch(context, {
    ensureSearch,
    routing,
    session,
    languages,
    rpcCalls,
  });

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
    loadedEngine: () => {
      const cached = cachedPath();
      const p = pool();
      return cached && p?.stateOf(cached).kind === "ready" ? p.engine(cached) : undefined;
    },
    projectPath: project,
    onProjectChanged: projectChanged.event,
    onEngineReady: engineReady.event,
  });

  registerRoots(context, { index: () => session.index, projectPath: project });

  return {
    guide,
    languages,
    searchState: () => search.state(),
    getProject: project,
    getIndex: () => session.index,
    get reloadPending() {
      return session.reloadPending;
    },
    checkForChanges: () => session.checkForChanges(),
    rpcCalls,
    engineState,
    loadedProjects: loadedStates,
    statusText: () => String(statusItem.text),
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
