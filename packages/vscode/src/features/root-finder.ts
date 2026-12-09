import {
  type AcceptTarget,
  type CatalogProject,
  factsOfClass,
  type PanGlossEngine,
  type Result,
} from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import type { Api, Handlers } from "@vern/ui/host";
import * as vscode from "vscode";
import { RootFinderController } from "../root-finder-controller.ts";
import { pageRoot, wirePage } from "../webview-panel.ts";
import type { SpellFeature } from "./spellcheck.ts";
import type { WordsFeature } from "./words.ts";

/** The sidebar view the Root finder page lives in (`contributes.views`). */
export const ROOT_FINDER_VIEW = "vern.rootFinder";

export interface RootFinderDeps {
  words: WordsFeature;
  /** The projects a run can be for. */
  catalog(): Promise<CatalogProject[]>;
  defaultProject(): string | undefined;
  /** A project's engine, loaded on first use. */
  engineFor(project: string): Promise<Result<PanGlossEngine>>;
  nameOf(project: string): string;
  indexOf(project: string): ProjectIndex | undefined;
  /** The FieldWorks project the cached copy came from, for the write guard. */
  sourceOf(project: string): string | undefined;
  /** Stops a project's serve (the next request starts it). */
  release(project: string): Promise<void>;
  spell: Pick<SpellFeature, "clearCaches" | "refreshAll" | "ignoreWords">;
  onProjectChanged: vscode.Event<void>;
  rpcCalls: (keyof Api)[];
  log(line: string): void;
}

export interface RootFinderFeature {
  controller: RootFinderController;
}

/**
 * The Root finder (#136): a webview view that proposes roots for the unknown words with PanGloss's batch `stems`
 * and writes the accepted ones to `.pangloss/roots.<lang>.json`. Where PanGloss lacks `stems` it says so quietly;
 * where it lacks `lexicon` an Accept restarts the serve.
 */
export function register(
  context: vscode.ExtensionContext,
  deps: RootFinderDeps,
): RootFinderFeature {
  let view: vscode.WebviewView | undefined;
  let projects: { project: string; label: string }[] = [];
  const notify = () => void view?.webview.postMessage({ type: "vern.changed" });
  const reading = deps.words.createController(() => {});

  const controller = new RootFinderController({
    projects: () => projects,
    defaultProject: deps.defaultProject,
    async prepare(project, filter, signal) {
      const onAbort = () => reading.dispose();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        await reading.setFilter(filter);
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
      if (signal.aborted) return { ok: false, error: { code: "cancelled", message: "cancelled" } };
      const v = reading.view();
      if (v.status === "error")
        return { ok: false, error: { code: "words_failed", message: v.error ?? "failed" } };
      return {
        ok: true,
        value: reading.classified(project).map((w) => factsOfClass(w.word, w.count, w.class)),
      };
    },
    engine: deps.engineFor,
    store(project): Result<AcceptTarget> {
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!folder)
        return {
          ok: false,
          error: { code: "no_workspace", message: "open a workspace folder to keep added roots" },
        };
      const ix = deps.indexOf(project);
      const lang = ix?.ws().find((w) => w.kind === "vern" && w.isDefault)?.id;
      if (!ix || !lang)
        return {
          ok: false,
          error: { code: "no_language", message: "the project has no default vernacular language" },
        };
      const gloss = ix.ws().find((w) => w.kind === "analysis" && w.isDefault)?.id ?? "en";
      const source = deps.sourceOf(project);
      return {
        ok: true,
        value: {
          workspaceDir: folder,
          lang,
          ...(source ? { projectPath: source } : {}),
          grammarName: deps.nameOf(project),
          glossLanguage: gloss,
        },
      };
    },
    async reload(project) {
      await deps.release(project);
      const engine = await deps.engineFor(project);
      return engine.ok ? engine.value.loadProject(project) : engine;
    },
    async ignore(project, words) {
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const lang = deps
        .indexOf(project)
        ?.ws()
        .find((w) => w.kind === "vern" && w.isDefault)?.id;
      if (folder) await deps.spell.ignoreWords(folder, lang, words);
    },
    accepted: () => {
      // The grammar accepts different words now: what was remembered about it is stale.
      deps.spell.clearCaches();
      void deps.spell.refreshAll();
    },
    changed: notify,
    log: deps.log,
  });

  const refreshProjects = async () => {
    const catalog = await deps.catalog();
    projects = catalog.map((c) => ({ project: c.project, label: deps.nameOf(c.project) }));
  };

  const handlers: Handlers = {
    "roots.current": async () => {
      await refreshProjects();
      return controller.state();
    },
    "roots.filter": ({ pattern, caseInsensitive, project }) => {
      void controller.setFilter({ pattern, caseInsensitive }, project);
      return null;
    },
    "roots.run": () => {
      void controller.run();
      return null;
    },
    "roots.cancel": () => {
      controller.cancel();
      return null;
    },
    "roots.accept": async ({ items }) => {
      await controller.accept(items);
      return null;
    },
    "roots.reject": ({ keys }) => {
      controller.reject(keys);
      return null;
    },
    "roots.ignore": async ({ keys }) => {
      await controller.ignore(keys);
      return null;
    },
  };
  const page = {
    dir: "roots",
    script: "roots",
    handlers,
    onCall: (m: string) => deps.rpcCalls.push(m as keyof Api),
  };
  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(v) {
      view = v;
      v.webview.options = { enableScripts: true, localResourceRoots: [pageRoot(context, page)] };
      wirePage(context, v.webview, page);
      // Nothing is read until the view is first shown: counting reads every file.
      void refreshProjects().then(() => controller.open());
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
    {
      dispose: () => {
        controller.dispose();
        reading.dispose();
      },
    },
    vscode.window.registerWebviewViewProvider(ROOT_FINDER_VIEW, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    deps.onProjectChanged(() => {
      reading.invalidate();
      controller.invalidate();
      if (view) void refreshProjects().then(() => controller.open());
    }),
  );
  return { controller };
}
