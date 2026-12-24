import {
  type CatalogProject,
  chooseGrammar,
  factsOfClass,
  type PanGlossEngine,
  type Result,
} from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import type { Api, Handlers } from "@vern/ui/host";
import * as vscode from "vscode";
import { type StemStoreDeps, storeTarget } from "../added-stems.ts";
import type { LexiconNotices } from "../lexicon-notices.ts";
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
  /** The grammar's own name, which PanGloss takes a roots document under. */
  nameOf(project: string): string;
  /** What to call a project on screen (`ProjectNames`). */
  label(project: string): string;
  /** The same for the log. */
  sharedLabel(project: string): string;
  indexOf(project: string): ProjectIndex | undefined;
  /** The FieldWorks project the cached copy came from, for the write guard. */
  sourceOf(project: string): string | undefined;
  spell: Pick<SpellFeature, "clearCaches" | "refreshAll" | "ignoreWords">;
  /** PanGloss's refusals of a resent lexicon; the view shows them. */
  lexiconNotices: LexiconNotices;
  onProjectChanged: vscode.Event<void>;
  /** An added project was opened, removed or reloaded. */
  onGrammarsChanged: vscode.Event<void>;
  rpcCalls: (keyof Api)[];
  log(line: string): void;
}

export interface RootFinderFeature {
  controller: RootFinderController;
}

/**
 * What the words of one project depend on: that it is open, its writing systems, and which of the open languages
 * the router (`chooseGrammar`) gives it.
 */
function usedBy(
  catalog: readonly CatalogProject[],
  project: string,
  tags: readonly string[],
  defaultProject: string | undefined,
): string {
  return JSON.stringify([
    catalog.find((c) => c.project === project)?.vernacular,
    tags.filter((t) => chooseGrammar([t], catalog, defaultProject)?.project === project),
  ]);
}

/**
 * The Root finder (#136): a webview view that proposes roots for the unknown words with PanGloss's batch `stems`
 * and writes the accepted ones to `.pangloss/roots.<lang>.json`. Where PanGloss lacks `stems` it says so quietly;
 * an Accept names the stems PanGloss cannot use, and a refusal with its reason.
 */
export function register(
  context: vscode.ExtensionContext,
  deps: RootFinderDeps,
): RootFinderFeature {
  let view: vscode.WebviewView | undefined;
  let projects: { project: string; label: string }[] = [];
  const notify = () => void view?.webview.postMessage({ type: "vern.changed" });
  const reading = deps.words.createController(() => {});

  const stemStore: StemStoreDeps = {
    workspaceFolder: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    nameOf: deps.nameOf,
    indexOf: deps.indexOf,
    sourceOf: deps.sourceOf,
    engineFor: deps.engineFor,
  };
  const controller = new RootFinderController({
    projects: () => projects,
    label: deps.label,
    sharedLabel: deps.sharedLabel,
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
    store: (project) => storeTarget(stemStore, project),
    async ignore(project, words) {
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const lang = deps
        .indexOf(project)
        ?.ws()
        .find((w) => w.kind === "vern" && w.isDefault)?.id;
      return folder ? deps.spell.ignoreWords(folder, lang, words) : false;
    },
    accepted: () => {
      // The grammar accepts different words now: what was remembered about it is stale.
      deps.spell.clearCaches();
      void deps.spell.refreshAll();
    },
    lexiconRefusal: (project) => deps.lexiconNotices.get(project),
    lexiconTaken: (project) => deps.lexiconNotices.set(project, undefined),
    changed: notify,
    log: deps.log,
  });

  /** The grammars the view last offered and their default; undefined until it was first opened. */
  let offered: readonly CatalogProject[] | undefined;
  let offeredDefault: string | undefined;
  /** The source `.fwdata` path of each copy offered last, so a reload (new copy, same source) is told from a close. */
  let offeredSources = new Map<string, string>();
  const refreshProjects = async (read?: {
    catalog: CatalogProject[];
    defaultProject: string | undefined;
  }) => {
    const catalog = read ? read.catalog : await deps.catalog();
    const defaultProject = read ? read.defaultProject : deps.defaultProject();
    offered = catalog;
    offeredDefault = defaultProject;
    offeredSources = new Map(
      catalog.flatMap((c) => {
        const s = deps.sourceOf(c.project);
        return s ? [[c.project, s] as const] : [];
      }),
    );
    projects = catalog.map((c) => ({ project: c.project, label: deps.label(c.project) }));
  };

  let syncing: Promise<void> = Promise.resolve();
  const syncCatalog = () => {
    if (!view || offered === undefined) return;
    // One update at a time so close projectChanged/grammarsChanged events compare against the state the prior one left.
    const next = syncing.then(async () => {
      if (!view || offered === undefined) return;
      const before = offered;
      const beforeDefault = offeredDefault;
      const beforeSources = offeredSources;
      const catalog = await deps.catalog();
      const nextDefault = deps.defaultProject();
      const shownFor = controller.state().project;
      // A run, its rows and the rejected ones are kept unless the words of the language in the view change.
      const tags = [...before, ...catalog].flatMap((c) => c.vernacular);
      const same =
        shownFor !== undefined &&
        usedBy(before, shownFor, tags, beforeDefault) ===
          usedBy(catalog, shownFor, tags, nextDefault);
      const was =
        (shownFor &&
          (deps.label(shownFor) || projects.find((p) => p.project === shownFor)?.label)) ||
        "";
      const prevSource = shownFor ? beforeSources.get(shownFor) : undefined;
      const replacement =
        shownFor && !catalog.some((c) => c.project === shownFor) && prevSource
          ? catalog.find((c) => deps.sourceOf(c.project) === prevSource)?.project
          : undefined;
      await refreshProjects({ catalog, defaultProject: nextDefault });
      // The scan is shared: it is read again for the new grammars before this view next reads from it.
      deps.words.follow(catalog);
      if (same) return notify();
      reading.invalidate();
      await controller.reroute(view?.visible === true, was, replacement);
    });
    syncing = next.then(
      () => undefined,
      (e: unknown) => {
        deps.log(`Vern roots: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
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
    "roots.accept": async ({ project, items }) => {
      await controller.accept(project, items);
      return null;
    },
    "roots.reject": ({ project, keys }) => {
      controller.reject(project, keys);
      return null;
    },
    "roots.ignore": async ({ project, keys }) => {
      await controller.ignore(project, keys);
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
      v.onDidChangeVisibility(
        () => {
          if (v.visible) void controller.shown();
        },
        undefined,
        context.subscriptions,
      );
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
    { dispose: deps.lexiconNotices.onChange(notify) },
    deps.words.onScanInvalidated(() => {
      // A resolved view that is hidden reads nothing (the Words view reads nothing hidden either).
      if (view) void controller.rescan(view.visible);
    }),
    deps.onProjectChanged(syncCatalog),
    deps.onGrammarsChanged(syncCatalog),
  );
  return { controller };
}
