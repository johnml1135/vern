import {
  type CatalogProject,
  type PanGlossEngine,
  type Result,
  routedWordsOfText,
  type SourceFile,
  type WordRouting,
  wsInfoFromReady,
} from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import type { WsInfo } from "@vern/fieldworks/types";
import type { Api, Handlers, HostPush, InterlinearMode } from "@vern/ui/host";
import * as vscode from "vscode";
import { loadCodeExtractors } from "../code-extractors.ts";
import { InterlinearController } from "../interlinear-controller.ts";
import type { LanguageHost } from "../language-host.ts";
import type { ProjectEvent } from "../project-registry.ts";
import { pageRoot, wirePage } from "../webview-panel.ts";
import { headwordsFromEngine } from "./analysis.ts";

export const INTERLINEAR_VIEW_TYPE = "vern.interlinearEditor";
export const INTERLINEAR_TOGGLE_COMMAND = "vern.interlinear.toggle";
export const INTERLINEAR_SET_MODE_COMMAND = "vern.interlinear.setMode";
export const INTERLINEAR_MODE_KEY = "interlinear.mode";

const MODE_LABELS: Record<InterlinearMode, string> = {
  glosses: "Glosses",
  morphemes: "Morphemes",
  both: "Both",
};

/** Normalizes arbitrary config values into a valid `InterlinearMode`. */
export function parseInterlinearMode(value: unknown): InterlinearMode {
  if (value === "morphemes" || value === "both" || value === "glosses") return value;
  return "glosses";
}

/** Formats the active status-bar pill text for the given display mode. */
export function interlinearStatusLabel(mode: InterlinearMode): string {
  return `$(list-flat) Interlinear: ${MODE_LABELS[mode]}`;
}

export interface InterlinearDeps {
  hasProject(): boolean;
  projectName(): string | undefined;
  languages: LanguageHost;
  routing(): Promise<{ catalog: readonly CatalogProject[]; defaultProject?: string }>;
  quietEngine(project?: string): Promise<PanGlossEngine | undefined>;
  readyEngine?(project?: string): PanGlossEngine | undefined;
  writingSystems?(project?: string): WsInfo[] | undefined;
  grammar(project?: string): { name: string; source: string; index: ProjectIndex } | undefined;
  sharedLabel(project: string): string;
  onProjectEvent?(listener: (event: ProjectEvent) => void): vscode.Disposable;
  log(line: string): void;
  rpcCalls: (keyof Api)[];
}

export interface InterlinearFeature {
  invalidate(): void;
  close(): void;
  activeCount(): number;
}

/**
 * Registers the opt-in `vern.interlinearEditor` custom text editor (`priority: "option"`), toggle
 * and mode commands, and status-bar pill (#767).
 */
export function register(
  context: vscode.ExtensionContext,
  deps: InterlinearDeps,
): InterlinearFeature {
  const code = loadCodeExtractors(context.extensionPath);
  const controllers = new Map<
    string,
    { controller: InterlinearController; panel: vscode.WebviewPanel }
  >();

  const currentMode = (): InterlinearMode =>
    parseInterlinearMode(vscode.workspace.getConfiguration("vern").get(INTERLINEAR_MODE_KEY));

  const writeMode = async (mode: InterlinearMode): Promise<void> => {
    const cfg = vscode.workspace.getConfiguration("vern");
    const target =
      cfg.inspect?.<InterlinearMode>(INTERLINEAR_MODE_KEY)?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global;
    await cfg.update(INTERLINEAR_MODE_KEY, mode, target);
  };

  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
  statusItem.command = INTERLINEAR_SET_MODE_COMMAND;
  statusItem.tooltip = "Change Vern interlinear display mode";

  const isInterlinearTabActive = (): boolean => {
    const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab;
    if (activeTab?.input instanceof vscode.TabInputCustom) {
      return activeTab.input.viewType === INTERLINEAR_VIEW_TYPE;
    }
    for (const entry of controllers.values()) {
      if (entry.panel.active) return true;
    }
    return false;
  };

  const renderStatus = (): void => {
    if (controllers.size > 0 && isInterlinearTabActive()) {
      statusItem.text = interlinearStatusLabel(currentMode());
      statusItem.show();
    } else {
      statusItem.hide();
    }
  };

  const wsForProject = (project: string): WsInfo[] => {
    const fromHost = deps.writingSystems?.(project);
    if (fromHost) return fromHost;
    const ready = deps.readyEngine?.(project);
    const fromReady = ready?.state.kind === "ready" ? wsInfoFromReady(ready.state) : undefined;
    return fromReady ?? deps.grammar(project)?.index.ws() ?? [];
  };

  async function buildRouting(): Promise<Result<WordRouting>> {
    let sources: Awaited<ReturnType<LanguageHost["sourcesResolver"]>>;
    try {
      sources = await deps.languages.sourcesResolver();
    } catch (e) {
      const message = `Cannot read language settings: ${e instanceof Error ? e.message : String(e)}`;
      deps.log(`Vern interlinear: ${message}`);
      return { ok: false, error: { code: "language_config", message } };
    }
    const { catalog, defaultProject } = await deps.routing();
    return {
      ok: true,
      value: {
        catalog,
        ...(defaultProject ? { defaultProject } : {}),
        ...(sources ? { sources: (f: SourceFile) => sources({ path: f.path, text: f.text }) } : {}),
        async segmenterOf(project) {
          const engine = await deps.quietEngine(project);
          return engine
            ? { ok: true, value: engine }
            : {
                ok: false,
                error: {
                  code: "no_project",
                  message: `the engine for ${deps.sharedLabel(project)} is not available`,
                },
              };
        },
      },
    };
  }

  const provider: vscode.CustomTextEditorProvider = {
    async resolveCustomTextEditor(document, webviewPanel) {
      const key = document.uri.toString();
      const post = (msg: HostPush) => void webviewPanel.webview.postMessage(msg);

      const snapshotOf = () => ({
        uri: document.uri.toString(),
        version: document.version,
        text: document.getText(),
        languageId: document.languageId,
        fsPath: document.uri.fsPath,
      });

      const controller = new InterlinearController({
        hasProject: () => deps.hasProject(),
        projectName: () => deps.projectName(),
        routeWords: async (file, signal) => {
          const routing = await buildRouting();
          if (!routing.ok) return routing;
          return routedWordsOfText(file, { routing: routing.value, code, signal });
        },
        analyzeWord: async (project, word, signal) => {
          if (!deps.hasProject()) return undefined;
          const engine = await deps.quietEngine(project);
          if (!engine || signal.aborted) return undefined;
          return engine.analyze(word, { detail: "full", lane: "background", signal });
        },
        wsOf: wsForProject,
        headwordsOf: async (project, analysis, ws, signal) => {
          const engine = deps.readyEngine?.(project);
          const index = deps.grammar(project)?.index;
          return headwordsFromEngine(engine, analysis, ws, index, signal);
        },
        mode: currentMode,
        pushDoc: (payload) => post({ type: "interlinear.doc", payload }),
        pushGlosses: (payload) => post({ type: "interlinear.glosses", payload }),
        pushStatus: (payload) => post({ type: "interlinear.status", payload }),
        applyEdit: async (edit) => {
          if (edit.version !== document.version) return false;
          const wsEdit = new vscode.WorkspaceEdit();
          const range = new vscode.Range(
            document.positionAt(edit.start),
            document.positionAt(edit.end),
          );
          wsEdit.replace(document.uri, range, edit.text);
          return vscode.workspace.applyEdit(wsEdit);
        },
        closeEditor: async () => {
          await vscode.commands.executeCommand("vscode.openWith", document.uri, "default");
        },
        setModeConfig: writeMode,
      });

      const handlers: Handlers = {
        "interlinear.ready": async () => {
          await controller.updateDoc(snapshotOf());
          return null;
        },
        "interlinear.edit": (params) => controller.handleEdit(params),
        "interlinear.setMode": async ({ mode }) => {
          await controller.setMode(parseInterlinearMode(mode));
          return null;
        },
        "interlinear.close": async () => {
          await controller.close();
          return null;
        },
        "interlinear.visibleLines": ({ startLine, endLine }) => {
          controller.setVisibleLines(startLine, endLine);
          return null;
        },
      };

      const page = {
        dir: "interlinear",
        script: "interlinear",
        handlers,
        onCall: (m: string) => deps.rpcCalls.push(m as keyof Api),
      };
      webviewPanel.webview.options = {
        enableScripts: true,
        localResourceRoots: [pageRoot(context, page)],
      };
      wirePage(context, webviewPanel.webview, page);

      controllers.set(key, { controller, panel: webviewPanel });
      renderStatus();

      const viewStateSub = webviewPanel.onDidChangeViewState(() => renderStatus());
      const disposeSub = webviewPanel.onDidDispose(() => {
        viewStateSub.dispose();
        disposeSub.dispose();
        controller.dispose();
        if (controllers.get(key)?.panel === webviewPanel) {
          controllers.delete(key);
        }
        renderStatus();
      });
    },
  };

  async function toggle(arg?: unknown): Promise<void> {
    const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab;
    const isUriArg =
      arg !== undefined &&
      arg !== null &&
      typeof arg === "object" &&
      "fsPath" in arg &&
      typeof (arg as { fsPath?: unknown }).fsPath === "string";
    if (isUriArg) {
      const targetUri = arg as vscode.Uri;
      const showingInterlinear =
        activeTab?.input instanceof vscode.TabInputCustom &&
        activeTab.input.viewType === INTERLINEAR_VIEW_TYPE &&
        activeTab.input.uri.toString() === targetUri.toString();
      await vscode.commands.executeCommand(
        "vscode.openWith",
        targetUri,
        showingInterlinear ? "default" : INTERLINEAR_VIEW_TYPE,
      );
      return;
    }
    if (activeTab?.input instanceof vscode.TabInputCustom) {
      if (activeTab.input.viewType === INTERLINEAR_VIEW_TYPE) {
        await vscode.commands.executeCommand("vscode.openWith", activeTab.input.uri, "default");
        return;
      }
    }
    const editorUri = vscode.window.activeTextEditor?.document.uri;
    if (editorUri) {
      await vscode.commands.executeCommand("vscode.openWith", editorUri, INTERLINEAR_VIEW_TYPE);
      return;
    }
    if (activeTab?.input instanceof vscode.TabInputText) {
      await vscode.commands.executeCommand(
        "vscode.openWith",
        activeTab.input.uri,
        INTERLINEAR_VIEW_TYPE,
      );
    }
  }

  async function setModeCommand(): Promise<void> {
    const cur = currentMode();
    const items: (vscode.QuickPickItem & { mode: InterlinearMode })[] = (
      ["glosses", "morphemes", "both"] as const
    ).map((mode) => ({
      label: MODE_LABELS[mode],
      description: mode === cur ? "(current)" : undefined,
      mode,
    }));
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: "Choose Vern interlinear display mode",
    });
    if (!picked) return;
    await writeMode(picked.mode);
  }

  const invalidateAll = () => {
    for (const entry of controllers.values()) {
      entry.controller.invalidate();
    }
  };

  context.subscriptions.push(
    statusItem,
    vscode.window.registerCustomEditorProvider(INTERLINEAR_VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand(INTERLINEAR_TOGGLE_COMMAND, toggle),
    vscode.commands.registerCommand(INTERLINEAR_SET_MODE_COMMAND, setModeCommand),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length === 0) return;
      const entry = controllers.get(e.document.uri.toString());
      if (!entry) return;
      void entry.controller.updateDoc({
        uri: e.document.uri.toString(),
        version: e.document.version,
        text: e.document.getText(),
        languageId: e.document.languageId,
        fsPath: e.document.uri.fsPath,
      });
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration(`vern.${INTERLINEAR_MODE_KEY}`)) return;
      for (const entry of controllers.values()) {
        entry.controller.refreshMode();
      }
      renderStatus();
    }),
    vscode.window.tabGroups.onDidChangeTabs(() => renderStatus()),
    vscode.window.tabGroups.onDidChangeTabGroups(() => renderStatus()),
    {
      dispose: () => {
        for (const entry of controllers.values()) entry.controller.dispose();
        controllers.clear();
      },
    },
  );

  if (deps.onProjectEvent) {
    context.subscriptions.push(
      deps.onProjectEvent((e) => {
        if (
          e.kind === "reloaded" ||
          e.kind === "closed" ||
          e.kind === "removed" ||
          e.kind === "set-changed" ||
          (e.kind === "opened" && e.oldCopy !== undefined && e.oldCopy !== e.newCopy)
        ) {
          invalidateAll();
        }
      }),
    );
  }

  return {
    invalidate: invalidateAll,
    close: () => {
      invalidateAll();
      renderStatus();
    },
    activeCount: () => controllers.size,
  };
}
