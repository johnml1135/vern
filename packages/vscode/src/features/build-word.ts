import { entryFromEngine, type PanGlossEngine, type Result } from "@vern/engine";
import type { WsInfo } from "@vern/fieldworks/types";
import type { Api, BuildWordMorpheme, BuildWordState, Handlers, HostPush } from "@vern/ui/host";
import * as vscode from "vscode";
import { BuildWordController, collectWarmAttestedWords } from "../build-word-controller.ts";
import type { ProjectSession } from "../project-session.ts";
import { pageRoot, wirePage } from "../webview-panel.ts";
import type { SearchFeature } from "./search.ts";
import type { WordsFeature } from "./words.ts";

/** The sidebar view the Build a Word page lives in (`contributes.views`). */
export const BUILD_WORD_VIEW = "vern.buildWord";
const COMMAND = "vern.buildWord";

export interface BuildWordDeps {
  session: ProjectSession;
  ensureEngine(): Promise<Result<PanGlossEngine>>;
  /** Returns the open project's engine only when it is already ready (never spawns `serve`). */
  readyEngine?: () => PanGlossEngine | undefined;
  /** Live writing systems from `ready.writingSystems` when the engine is ready (`#1745`). */
  writingSystems?: () => WsInfo[] | undefined;
  search: Pick<SearchFeature, "searchMorphemes">;
  words: Pick<WordsFeature, "controller">;
  onProjectChanged: vscode.Event<void>;
  /** Settles when the last project is open again at start-up; nothing is announced for it. */
  restored: Promise<unknown>;
  rpcCalls: (keyof Api)[];
}

export interface BuildWordFeature {
  controller: BuildWordController;
  state(): BuildWordState;
  setRoot(root: BuildWordMorpheme | undefined): Promise<void>;
  setAffixes(affixes: BuildWordMorpheme[]): Promise<void>;
}

/** Build a Word (`vern#292`): inflectional word synthesis via `templates` and `generate`. */
export function register(context: vscode.ExtensionContext, deps: BuildWordDeps): BuildWordFeature {
  let view: vscode.WebviewView | undefined;
  const notify = () => void view?.webview.postMessage({ type: "vern.changed" } satisfies HostPush);

  const controller = new BuildWordController({
    hasProject: () => deps.session.project !== undefined,
    projectKey: () => deps.session.project?.cachedPath,
    ws: () => deps.writingSystems?.() ?? deps.session.index?.ws(),
    engine: () => deps.ensureEngine(),
    warmAttestedWords: () =>
      collectWarmAttestedWords(deps.words.controller.scanned, deps.session.project?.cachedPath),
    showFullFeatureNames: () =>
      vscode.workspace
        .getConfiguration("vern")
        .get<boolean>("morphemes.showFullFeatureNames", false),
    changed: notify,
  });

  const handlers: Handlers = {
    "buildWord.current": async () => {
      await deps.restored;
      return controller.state();
    },
    "buildWord.setRoot": ({ root }) => {
      void controller.setRoot(root).catch(() => undefined);
      return null;
    },
    "buildWord.setAffixes": ({ affixes }) => {
      void controller.setAffixes(affixes).catch(() => undefined);
      return null;
    },
    "buildWord.copy": async ({ text }) => {
      await vscode.env.clipboard.writeText(text);
      return null;
    },
    "buildWord.search": async ({ query }) => {
      await vscode.commands.executeCommand("vern.searchMorphemes", { query });
      return null;
    },
    "search.morphemes": (params) => deps.search.searchMorphemes(params),
    "entry.get": ({ id }) => entryFromEngine(deps.readyEngine?.(), id, deps.session.index),
  };

  const page = {
    dir: "build-word",
    script: "build-word",
    handlers,
    onCall: (m: string) => deps.rpcCalls.push(m as keyof Api),
  };

  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(v) {
      view = v;
      v.webview.options = { enableScripts: true, localResourceRoots: [pageRoot(context, page)] };
      wirePage(context, v.webview, page);
      v.onDidDispose(
        () => {
          if (view === v) view = undefined;
        },
        undefined,
        context.subscriptions,
      );
    },
  };

  context.subscriptions.push(
    // A pick, a close or a reload: nothing chosen in the old project stays, and its late answers are dropped.
    deps.onProjectChanged(() => controller.projectChanged()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.morphemes.showFullFeatureNames")) {
        controller.refreshSettings();
      }
    }),
    vscode.window.registerWebviewViewProvider(BUILD_WORD_VIEW, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand(COMMAND, async () => {
      await vscode.commands.executeCommand(`${BUILD_WORD_VIEW}.focus`);
    }),
  );

  return {
    controller,
    state: () => controller.state(),
    setRoot: (root) => controller.setRoot(root),
    setAffixes: (affixes) => controller.setAffixes(affixes),
  };
}
