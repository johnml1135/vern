import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import {
  type CatalogProject,
  CONFIG_FILE,
  type EngineState,
  emptyDocument,
  type PanGlossEngine,
  type Result,
  type RoutedSearchDeps,
  readRoots,
  rootsPath,
  type TextPolicyRequest,
  textPolicyRequests,
  UNCHECKED_NOTE,
  type WordAnalysis,
  type WordListsRequest,
  type WorkspaceDeps,
  wordListPath,
} from "@vern/engine";
import { openProject, ProjectIndex } from "@vern/fieldworks";
import type { WsInfo } from "@vern/fieldworks/types";
import type {
  Api,
  BuildWordMorpheme,
  BuildWordState,
  EntryChoice,
  MorphemeSearchParams,
  MorphemeSearchReply,
  SearchState,
  SelectionState,
} from "@vern/ui/host";
import * as vscode from "vscode";
import {
  AddedProjects,
  addProject as addAnotherProject,
  addedMessage,
  addedProjects,
  addsEntry,
  type ProjectListSetting,
} from "./added-projects.ts";
import {
  removeStem,
  restoreStem,
  runEditStemForm,
  type StemStoreDeps,
  saveNotice,
  storeTarget,
} from "./added-stems.ts";
import {
  anyInside,
  listUnpackedBackups,
  openBackup,
  type RemoveResult,
  removeBackups,
  sweepPartialBackups,
} from "./backup.ts";
import { locateBinary, pinnedVersion, resolveBinary } from "./binary.ts";
import { EngineHint } from "./engine-hint.ts";
import { EngineSession } from "./engine-session.ts";
import { type AnalysisFeature, register as registerAnalysis } from "./features/analysis.ts";
import { type BuildWordFeature, register as registerBuildWord } from "./features/build-word.ts";
import { register as registerCspell } from "./features/cspell.ts";
import { Editors } from "./features/editors.ts";
import { register as registerFwmd } from "./features/fwmd.ts";
import {
  type InterlinearFeature,
  register as registerInterlinear,
} from "./features/interlinear.ts";
import { register as registerLanguageLens } from "./features/language-lens.ts";
import { register as registerRootFinder } from "./features/root-finder.ts";
import { register as registerRoots } from "./features/roots.ts";
import { register as registerSampleGrammar } from "./features/sample-grammar.ts";
import { register as registerSearch, type SearchFeature } from "./features/search.ts";
import { ShownDocuments } from "./features/shown-documents.ts";
import { register as registerSpellDictionaries } from "./features/spell-dictionaries.ts";
import { register as registerSpellKeyboard } from "./features/spell-keyboard.ts";
import { register as registerSpellStatus } from "./features/spell-status.ts";
import { EDIT_ADDED_COMMAND, register as registerSpell } from "./features/spellcheck.ts";
import { register as registerTextPolicy } from "./features/text-policy.ts";
import { register as registerWordReport } from "./features/word-report.ts";
import { register as registerWords } from "./features/words.ts";
import { pickerGrammars } from "./fwmd-pickers.ts";
import { type GrammarProject, vernacularOf } from "./grammar-catalog.ts";
import { GrammarChangeSet, reloadChanged, reloadProblems } from "./grammar-change.ts";
import { createLanguageHost, type LanguageHost, nodeFs } from "./language-host.ts";
import { LexiconNotices } from "./lexicon-notices.ts";
import { type ProblemSink, reportLoadProblems } from "./load-problems.ts";
import { OpenDocuments } from "./open-documents.ts";
import { connectOpenDocuments, textSourceOf } from "./open-documents-adapter.ts";
import { openRefusedFile } from "./open-place.ts";
import { watchPangloss } from "./pangloss-folder.ts";
import { type PanGlossInfo, PanGlossLocator } from "./pangloss-locator.ts";
import {
  type ChoiceInput,
  type ChoiceUi,
  chooseProject,
  chosenRows,
  openBackupFile,
  pickerRows,
} from "./project-choice.ts";
import { ProjectRegistry } from "./project-registry.ts";
import { POLL_MS, ProjectSession, SETTLE_MS, watchProjectFolder } from "./project-session.ts";
import { defaultProjectsFolder, type ProjectEntry } from "./projects.ts";
import { refusalLocation } from "./refusal-location.ts";
import type { RootFinderController } from "./root-finder-controller.ts";
import { handleRootsOnDisk, RootsCache, rootsFileDiffers } from "./roots-cache.ts";
import { sendRoots, unreadableRoots } from "./roots-send.ts";
import { installedSampleProjects, SAMPLE_ROOTS_KEY } from "./sample-grammar.ts";
import { entryChoices } from "./search-controller.ts";
import type { SpellFinding } from "./spell-checker.ts";
import { languageOfListFile, samePath } from "./spell-ignore.ts";
import { noticeOldWordLists } from "./spell-notices.ts";
import { projectChosen } from "./startup.ts";
import {
  chooseRefused,
  grammarChangeStatus,
  type LoadedState,
  OPEN_REFUSED_COMMAND,
  refusedLocationOf,
  statusView,
} from "./status.ts";
import { notifyUnsaved } from "./unsaved-notice.ts";
import { isListRefusal, WordListRefusals } from "./word-list-refusals.ts";
import { type PlaceRow, placesOf, type WordsView } from "./words-controller.ts";
import { rowFlags, whyLines } from "./words-why.ts";
import { WorkspaceInputs } from "./workspace-inputs.ts";

const PROJECT_KEY = "vern.project";
/** Set by "Close project" (#494): this workspace has no project until one is chosen again, whatever `vern.grammarProjects` lists. */
const CLOSED_KEY = "vern.projectClosed";
/** The folder a person last browsed to when the projects folder had nothing (global state, never a setting). */
const CHOSEN_FOLDER_KEY = "vern.chosenProjectsFolder";

/** What the integration test can observe. */
export interface VernApi {
  /** Version of this API shape; 1 is the first. Another extension checks it before using a newer member. */
  readonly apiVersion: 1;
  /**
   * The PanGloss Vern runs: its path, the version the binary reports (`pangloss --version`) and where
   * it came from. Resolves after any first-use download (one shared download); rejects with an `Error`
   * whose `reason` is `unsupported`, `download`, `hash-mismatch`, `write`, `version-unreadable` or
   * `cancelled`. A `vern.pangloss.path` override is version-checked the same way.
   */
  getPanGloss(): Promise<PanGlossInfo>;
  /** Fires when `vern.pangloss.path` changes or a new resolution replaces the path; call `getPanGloss()` again. */
  readonly onDidChangePanGloss: vscode.Event<void>;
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
  /** The last 200 lines written to the Vern output channel, with times. For tests: they print it when they fail. */
  outputTrace(): readonly string[];
  /** Resolves once every `vern.pangloss` / `vern.engine` settings event received so far has been fully handled (the pool reset or kept). For tests. */
  settingsHandled(): Promise<void>;
  /** Every project whose serve is resident, least recently used first, with its state. */
  loadedProjects(): readonly LoadedState[];
  /** The status bar's current text. */
  statusText(): string;
  /** The status bar item's tooltip, as markdown when it has links. */
  statusTooltip(): string;
  /** True while the things that run only with a chosen project are started (#482). */
  projectScopedRunning(): boolean;
  /** The "changed in FieldWorks" status item as shown now (text and tooltip), or undefined while it is hidden. For tests (#327). */
  grammarChangeStatus(): { text: string; tooltip: string } | undefined;
  /** The extra grammar projects of `vern.grammarProjects` as last synced: each source and the cached copy Vern reads. For tests (#336). */
  extraProjects(): { source: string; cachedPath: string }[];
  /** The last analysis `vern.showAnalysis` produced. */
  lastAnalysis(): WordAnalysis | undefined;
  /** The word list a selection or the whole-document command produced. */
  lastSelection(): SelectionState | undefined;
  /** The one language-per-span resolution (language-host.ts); later features reuse it. */
  readonly languages: LanguageHost;
  /** The rows "Vern: Pick FieldWorks Project" lists now (the QuickPick is not shown). For tests (#296). */
  projectChoices(): Promise<ProjectEntry[]>;
  /** The extension's global storage folder; a downloaded sample lands under `samples/` in it. For tests (#296). */
  readonly globalStorage: string;
  /** The examples the Search page shows when nothing matches: entries of the open grammar. For tests (#297). */
  searchExamples(): EntryChoice[] | null;
  /** The morpheme search page's state (features/search.ts). */
  searchState(): SearchState;
  /** Test only: waits this long (ms) before each untraced parse of the next searches; 0 ends it. Does nothing outside ExtensionMode.Test. */
  slowSearchParses(ms: number): void;
  /** Runs `search.morphemes` directly (for integration tests). */
  searchMorphemes(params: MorphemeSearchParams): Promise<MorphemeSearchReply>;
  /** Test only: opens the Search view's MorphemePicker dropdown with a seed query/filter. */
  openMorphemePicker(params: MorphemeSearchParams | undefined): void;
  /** The Words view's current groups, filter and error (features/words.ts). */
  wordsView(): WordsView;
  /** The Words view's message line (the share, the language and the filter, then what the scan covered; #378). */
  wordsMessage(): string | undefined;
  /** The words of the Words view's selected rows. For tests. */
  wordsSelection(): string[];
  /** Reads of the workspace the Words view began (whole and patched), and whether it is stale while hidden. For tests (#470). */
  wordsScans(): {
    full: number;
    patched: number;
    staleHidden: boolean;
    settled: boolean;
  };
  /** One word's places in the Words view, one row per file (what the tree lists under the word). */
  wordPlaces(project: string | undefined, word: string): PlaceRow[];
  /** The lines the Words tree shows first under a word: why PanGloss put it where it is (#525). */
  wordWhy(project: string | undefined, word: string): string[];
  /** The tree item's `contextValue` for a word of the Words view (which menu entries it gets), or undefined (#525). */
  wordFlags(project: string | undefined, word: string): string | undefined;
  /** The spell findings of the last run for a document (features/spellcheck.ts). */
  spellFindings(uri: vscode.Uri): readonly SpellFinding[];
  /** Recheck every open vernacular document now. */
  refreshSpell(): Promise<void>;
  /** The text of the spell status item (features/spell-status.ts), for the document in the active editor. For tests. */
  spellStatusText(): string;
  /** The text and tooltip of the language status item (features/language-lens.ts) for the active editor. For tests. */
  languageStatusText(): string;
  languageStatusTooltip(): string;
  /** How many findings VS Code holds as diagnostics for a document (a window of them for a large one, #283). */
  spellMarked(uri: vscode.Uri): number;
  /** The Root finder's model (features/root-finder.ts): count, run and read its rows without a webview. For tests. */
  readonly rootFinder: Pick<
    RootFinderController,
    "open" | "setFilter" | "run" | "cancel" | "state" | "accept"
  >;
  /** Build a Word state and test helpers (features/build-word.ts). */
  buildWordState(): BuildWordState;
  buildWordSetRoot(root: BuildWordMorpheme | undefined): Promise<void>;
  buildWordSetAffixes(affixes: BuildWordMorpheme[]): Promise<void>;
}

export function activate(context: vscode.ExtensionContext): VernApi {
  const rpcCalls: (keyof Api)[] = [];
  const state = context.workspaceState;
  const channel = vscode.window.createOutputChannel("Vern");
  /** Every line written to the output channel, kept so a test can show them when it fails. */
  const trace: string[] = [];
  const output = {
    appendLine: (line: string) => {
      trace.push(`${new Date().toISOString()} ${line}`);
      if (trace.length > 200) trace.shift();
      channel.appendLine(line);
    },
    show: (preserve?: boolean) => channel.show(preserve),
    dispose: () => channel.dispose(),
  };
  // The status items exist only while a project is chosen (#482): `scoped` below makes and disposes them.
  let statusItem: vscode.StatusBarItem | undefined;
  // Says the open project changed in FieldWorks (#327); hidden otherwise. A click is the reload.
  let changeItem: vscode.StatusBarItem | undefined;
  let hintItem: vscode.StatusBarItem | undefined;
  // The open project's tracker is the session's; the extras have a set of their own (#336). The item lists both.
  const extraChanges = new GrammarChangeSet({
    now: () => Date.now(),
    settleMs: SETTLE_MS,
    onChange: () => renderChanges(),
  });
  const renderChanges = () => {
    const time = (since: number) => new Date(since).toLocaleTimeString();
    const changes = [
      ...(session.project ? [{ source: session.project.sourcePath, change: session.change }] : []),
      ...extraChanges.changes,
    ];
    const v = grammarChangeStatus(
      changes.map(({ source, change }) => ({
        project: source,
        change,
        time: change.kind === "current" ? "" : time(change.since),
      })),
      names.among(changes.map((c) => c.source)),
    );
    if (!changeItem) return;
    if (!v) {
      changeItem.hide();
      return;
    }
    changeItem.text = v.text;
    changeItem.tooltip = v.tooltip;
    changeItem.show();
  };
  let analysis: AnalysisFeature | undefined;
  let buildWord: BuildWordFeature | undefined;
  let interlinear: InterlinearFeature | undefined;
  const openDocs = new OpenDocuments<vscode.TextDocument>({
    log: (line) => output.appendLine(line),
    source: textSourceOf,
  });
  context.subscriptions.push(openDocs);

  // A reload swaps the cached copy; the engine restarts on the new one at the next analysis.
  const indexOptions = { repositoryDir: repositoryDir() };
  const problemSink: ProblemSink = {
    log: (line) => output.appendLine(line),
    warn: (message) => void vscode.window.showWarningMessage(message),
  };
  /** The one place a project is named (#677), plus lifecycle, project set, and memo eviction. */
  const rootsCache = new RootsCache({
    folder: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    langOf: defaultTagOf,
  });
  const workspaceInputs = new WorkspaceInputs(() => ({
    rootsCache,
    lexiconNotices,
    listRefusals,
  }));
  const session = new ProjectSession(
    context.globalStorageUri.fsPath,
    indexOptions,
    async (previousCachedPath) => {
      // The reload made a new cached copy; the serve on the old one is of no further use.
      const next = session.project;
      await registry.invalidate(previousCachedPath, {
        ...(next ? { newCopy: next.cachedPath, source: next.sourcePath } : {}),
      });
    },
    (source, problems) => loadProblems(source, problems),
    renderChanges,
    (source) => registry.names.label(source),
  );
  context.subscriptions.push(session);

  let registryWsOf: ((project: string) => WsInfo[] | undefined) | undefined;
  const registry = new ProjectRegistry({
    primary: session,
    wsOf: (p) => registryWsOf?.(p),
    extras: {
      open: async (source) => {
        const handle = await openProject(source, { cacheDir: context.globalStorageUri.fsPath });
        const index = await ProjectIndex.build(handle.cachedPath, indexOptions);
        loadProblems(source, [...handle.problems, ...index.problems()]);
        const scope = added.opened(source);
        if (scope) {
          const open = openGrammar();
          const main = grammarOf();
          const message = (use: "shown" | "shared") => {
            const label = names.among([source], use);
            return (
              addedMessage(
                {
                  name: label(source),
                  project: handle.cachedPath,
                  vernacular: vernacularOf(index),
                },
                open && main
                  ? {
                      name: label(open.cachedPath),
                      project: open.cachedPath,
                      vernacular: vernacularOf(open.index),
                    }
                  : undefined,
              ) +
              (scope === "global" ? " It is in your user settings, so every window uses it." : "")
            );
          };
          output.appendLine(message("shared"));
          void vscode.window.showInformationMessage(message("shown"));
        }
        return { handle, index };
      },
      reindex: (cached) => ProjectIndex.build(cached, indexOptions),
      onError: (source, e) => {
        void vscode.window.showErrorMessage(
          `Vern: cannot open grammar project "${source}": ${String(e)}`,
        );
        void added.failed(source).catch(settingRefused);
      },
    },
    engine: {
      release: (p) => engineSession.release(p),
      stop: () => engineSession.stop(),
      resume: () => engineSession.resume(),
    },
    workspaceInputs,
    state: {
      isChosen: () => isChosen(),
      isClosed: () => closed(),
      listed: () => listedProjects(),
      configuredRaw: () =>
        vscode.workspace.getConfiguration("vern").get<string[]>("grammarProjects") ?? [],
      rememberOpen: async (path) => {
        await state.update(PROJECT_KEY, path);
        await state.update(CLOSED_KEY, undefined);
      },
      rememberClosed: async () => {
        await state.update(PROJECT_KEY, undefined);
        await state.update(CLOSED_KEY, true);
      },
    },
    beforeClose: async () => {
      // A restore that is still opening the saved project finishes first, so it cannot set it again.
      await restoring;
    },
    startScoped: (add) => {
      add({
        dispose: () => {
          openDocs.clear();
        },
      });
      add(connectOpenDocuments(openDocs, shown, (doc) => analysis?.isVernDocument(doc) ?? false));
      add(statusItems());
      add(pollExtras());
      for (const w of watchConfigFiles()) add(w);
      add(spell.watchLists());
      add(words.watchFiles());
    },
    onScopedChanged: ({ chosen, started }) => {
      void vscode.commands.executeCommand("setContext", "vern.projectChosen", chosen);
      void addedNow().then((list) =>
        vscode.commands.executeCommand("setContext", "vern.hasAddedProjects", list.length > 0),
      );
      if (started) {
        sweepBackups();
        void noticeOldWordLists({
          roots: (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
          memento: context.workspaceState,
          list: (dir) => (existsSync(dir) ? readdirSync(dir) : []),
          log: (line) => output.appendLine(line),
          show: (m) =>
            void vscode.window.showWarningMessage(m, "Show how to keep them").then(async (pick) => {
              if (!pick) return;
              // vsce packages CHANGELOG.md as changelog.md; a development host has the original name.
              const packed = vscode.Uri.joinPath(context.extensionUri, "changelog.md");
              const notes = existsSync(packed.fsPath)
                ? packed
                : vscode.Uri.joinPath(context.extensionUri, "CHANGELOG.md");
              // The preview editor stays on the notes; `markdown.showPreview` would follow the next Markdown file.
              await vscode.commands.executeCommand(
                "vscode.openWith",
                notes.with({ fragment: "breaking-changes" }),
                "vscode.markdown.preview.editor",
              );
            }),
        });
      }
    },
    onReopened: () => resync(),
    onExtrasChanged: trackExtras,
  });
  context.subscriptions.push(registry);
  const names = registry.names;
  const loadProblems = (source: string, problems: readonly string[]) =>
    reportLoadProblems(names.file(source), problems, problemSink, names.file(source, "shared"));

  // Per-project memo eviction on reload (#327, #336, #697) and close (#494) lives inside ProjectRegistry.
  context.subscriptions.push(
    registry.onInvalidate(({ reason }) => {
      if (reason === "close") {
        for (const n of lexiconNotices.list()) lexiconNotices.forget(n.project);
        listRefusals.clear();
        rootsCache.invalidate();
        engineHint.recovered();
      }
      spell.clearCaches();
      search.reset();
      analysis?.invalidate();
      openDocs.invalidate();
      if (reason === "close") {
        analysis?.close();
        interlinear?.close();
      } else {
        interlinear?.invalidate();
      }
    }),
  );

  const projectChanged = new vscode.EventEmitter<void>();
  const panGlossChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(panGlossChanged);
  // One resolution at a time, shared by the engine and `getPanGloss()`, so a first-use download runs once.
  const panGloss = new PanGlossLocator({
    resolve: () => locateBinary(context),
    onChange: () => panGlossChanged.fire(),
  });
  const engineReady = new vscode.EventEmitter<void>();
  context.subscriptions.push(projectChanged, engineReady);
  context.subscriptions.push(
    registry.onEvent((e) => {
      if (e.kind === "opened" || e.kind === "reloaded" || e.kind === "closed") {
        projectChanged.fire();
      }
      if (e.kind === "removed" || e.kind === "set-changed") {
        grammarsChanged.fire();
      }
    }),
  );
  const project = () => state.get<string>(PROJECT_KEY);
  const closed = () => state.get<boolean>(CLOSED_KEY) === true;
  /** The projects of `vern.grammarProjects`; none while the workspace is closed (the setting is never edited, #494). */
  const listedProjects = (): string[] =>
    closed()
      ? []
      : (vscode.workspace.getConfiguration("vern").get<string[]>("grammarProjects") ?? []);
  const isChosen = () => projectChosen(project(), listedProjects(), closed());
  const grammarSetting: ProjectListSetting = {
    inspect: () => {
      const all = vscode.workspace.getConfiguration("vern").inspect<string[]>("grammarProjects");
      return { global: all?.globalValue, workspace: all?.workspaceValue };
    },
    hasWorkspace: () =>
      vscode.workspace.workspaceFile !== undefined ||
      (vscode.workspace.workspaceFolders?.length ?? 0) > 0,
    write: (scope, value) =>
      vscode.workspace
        .getConfiguration("vern")
        .update(
          "grammarProjects",
          value,
          scope === "workspace"
            ? vscode.ConfigurationTarget.Workspace
            : vscode.ConfigurationTarget.Global,
        ),
  };
  const added = new AddedProjects(grammarSetting);
  /** The added projects the setting names, closed workspace or not: what "Remove" lists. */
  const settingRefused = (e: unknown) =>
    void vscode.window.showErrorMessage(
      `Vern: cannot change the setting vern.grammarProjects: ${String(e)}`,
    );
  const addedNow = () =>
    addedProjects(
      vscode.workspace.getConfiguration("vern").get<string[]>("grammarProjects") ?? [],
      project(),
    );
  const cachedPath = () => session.project?.cachedPath;
  const engineState = (): EngineState => {
    const cached = cachedPath();
    return (cached && engineSession.stateOf(cached)) || { kind: "idle" };
  };
  const loadedStates = (): LoadedState[] =>
    engineSession.loaded().map((l) => ({
      project: l.project,
      state: engineSession.stateOf(l.project),
    }));
  const lexiconNotices = new LexiconNotices();
  /** The roots refusals, each with its file when the workspace still has it. */
  const rootsRefusals = () =>
    lexiconNotices.list().map((n) => ({ ...n, file: rootsFileOf(n.project) }));
  /** The refused word lists of the grammars open now. */
  const openRefusals = () => listRefusals.list(registry.catalog().map((c) => c.project));
  /** A project's own file, not the copy Vern reads. */
  const sourceOf = (p: string) => registry.sourceOf(p);
  const grammarLabels = (projects: readonly string[]) => {
    const label = names.among(projects);
    return new Map(projects.map((p) => [p, label(p)]));
  };
  const refusalTooltip = (markdown: string) => {
    const tooltip = new vscode.MarkdownString(markdown);
    tooltip.isTrusted = { enabledCommands: [OPEN_REFUSED_COMMAND] };
    return tooltip;
  };
  context.subscriptions.push(
    vscode.commands.registerCommand(OPEN_REFUSED_COMMAND, async (path: unknown) => {
      const roots = rootsRefusals();
      const lists = openRefusals();
      const file = await chooseRefused(
        path,
        roots,
        lists,
        async (files) => {
          const picked = await vscode.window.showQuickPick(
            files.map((f) => ({
              label: basename(f.file),
              description: f.detail,
              file: f.file,
            })),
            { placeHolder: "Open which refused file?", matchOnDescription: true },
          );
          return picked?.file;
        },
        names.among(roots.map((n) => n.project)),
      );
      if (file)
        await openRefusedFile(file, refusedLocationOf(file, rootsRefusals(), openRefusals()));
    }),
  );
  const render = () => {
    const roots = rootsRefusals();
    const lists = openRefusals();
    // The Command Palette offers "Open Refused File" only while there is one.
    void vscode.commands.executeCommand(
      "setContext",
      "vern.hasRefusedFile",
      lists.length > 0 || roots.some((r) => r.file !== undefined),
    );
    if (!statusItem) return;
    const loaded = loadedStates();
    const picked = project();
    const label = names.among([
      ...loaded.map((l) => l.project),
      ...roots.map((r) => r.project),
      ...(picked ? [picked] : []),
    ]);
    const v = statusView(loaded, picked, roots, lists, label);
    statusItem.text = v.text;
    statusItem.tooltip = v.markdown === undefined ? v.tooltip : refusalTooltip(v.markdown);
    statusItem.show();
    // It names the same projects, so an added one of the same name changes it too.
    renderChanges();
  };
  lexiconNotices.onChange(render);
  context.subscriptions.push({ dispose: () => lexiconNotices.dispose() });

  let spellDictionaries: ReturnType<typeof registerSpellDictionaries> | undefined;
  const listRefusals = new WordListRefusals(
    (message, path, location) => {
      const open = "Open File";
      void vscode.window.showWarningMessage(message, open).then(
        async (picked) => {
          if (picked !== open) return;
          const current = openRefusals().find((l) => samePath(l.path) === samePath(path));
          try {
            await openRefusedFile(path, current ? refusalLocation(current) : location);
          } catch (e) {
            output.appendLine(
              `Vern: could not open refused word list: ${e instanceof Error ? e.message : String(e)}`,
            );
          }
        },
        (e: unknown) => {
          output.appendLine(
            `Vern: warning action failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        },
      );
    },
    {
      open: () => registry.catalog().map((c) => c.project),
      grammar: (path, project) => {
        const tag = languageOfListFile(path)?.toLowerCase();
        const holders = registry
          .catalog()
          .filter((c) => c.vernacular.some((v) => v.toLowerCase() === tag));
        return holders.length > 1
          ? grammarLabels(holders.map((c) => c.project)).get(project)
          : undefined;
      },
    },
  );
  listRefusals.onChange(render);
  // The engine side (binary, pool, router, settings snapshot) lives in EngineSession, which has no vscode import.
  const engineSession = new EngineSession({
    resolveBinary: () => resolveBinary(() => panGloss.resolution()),
    minVersion: pinnedVersion(context),
    onTooOld: (message) => void vscode.window.showErrorMessage(`Vern: ${message}`),
    settings: () => {
      const cfg = vscode.workspace.getConfiguration("vern");
      return {
        guess: cfg.get<boolean>("pangloss.guess") === true,
        maxResident: cfg.get<number>("engine.maxResident"),
        idleMinutes: cfg.get<number>("engine.idleMinutes"),
      };
    },
    folders: () => vscode.workspace.workspaceFolders?.map((f) => f.uri.fsPath) ?? [],
    // Tests point this at an empty directory so a developer's own ~/.pangloss cannot change a result.
    userRoot: userConfigRoot(),
    fs: nodeFs,
    sourceOf: (cached) => registry.sourceOf(cached),
    catalog: () => registry.catalog(),
    defaultProject: cachedPath,
    // The workspace's roots file for the project's default language: a respawned serve is handed it again.
    lexiconOf: rootsOf,
    onLexiconResent: (p, refusal, location) => lexiconNotices.set(p, refusal, location),
    // The workspace's word lists for the project's languages: a respawned serve is handed them again.
    wordListsOf,
    onWordListsRefused: (project, request, error) => {
      if (
        request.mode === "patch" ||
        !("document" in request) ||
        typeof request.document !== "string" ||
        !isListRefusal(error.code)
      )
        return;
      const path = workspaceInputs.listPathFor(request.document, project);
      if (path)
        listRefusals.refused(
          path,
          project,
          request.document,
          error.message,
          false,
          refusalLocation(error),
        );
    },
    onWordListsTaken: (project, request) => {
      const path =
        request.mode !== "patch" && "document" in request && typeof request.document === "string"
          ? workspaceInputs.listPathFor(request.document, project)
          : undefined;
      if (path) listRefusals.taken(path, project);
    },
    // The workspace's text policy for the project's languages, read fresh at every start too.
    textPolicyOf,
    onLog: (line) => output.appendLine(line),
    onChange: render,
    // The edge into ready for a project: spell check can now answer what it had to skip.
    onReady: () => engineReady.fire(),
    // Import warnings of the project's serve (`ready.diagnostics`), each with its code in the log.
    onImportWarnings: (p, diagnostics) =>
      loadProblems(
        sourceOf(p) ?? p,
        diagnostics.map((d) => `${d.code}: ${d.description}`),
      ),
    dictionaries: () => spellDictionaries?.dictionaries.packs() ?? [],
    onPackRefused: (_project, language, message) =>
      void vscode.window.showWarningMessage(
        language
          ? `Vern: PanGloss refused the ${language} dictionary (${message}). It is not used for this project.`
          : `Vern: PanGloss refused the spelling dictionaries (${message}). None is used for this project.`,
      ),
  });

  registryWsOf = (p) => engineSession.writingSystemsOf(p);

  /** The open project's cached copy and index, as a catalog entry. */
  const openGrammar = () =>
    session.project && session.index
      ? { cachedPath: session.project.cachedPath, index: session.index }
      : undefined;

  /** Writing systems for a project, preferring live `ready.writingSystems` (`#1745`) over `ProjectIndex.ws()`. */
  const wsOf = (project?: string) => {
    const p = project ?? cachedPath();
    return engineSession.writingSystemsOf(p) ?? grammarOf(p)?.index.ws() ?? [];
  };

  /** A project's engine (the open project's when none is named). */
  async function engineFor(project?: string): Promise<Result<PanGlossEngine>> {
    await restoring;
    // The one gate: a project named by a command link, an RPC call or a stale list item is loaded only if it is in the catalog.
    if (project && !registry.catalog().some((c) => c.project === project))
      return {
        ok: false,
        error: { code: "no_project", message: `project ${project} is not open` },
      };
    return engineSession.engineOf(project ?? cachedPath());
  }

  /** Makes the open extras equal `vern.grammarProjects` (opens a cached copy each, never starts a serve). */
  async function syncExtras(): Promise<void> {
    await restoring;
    await registry.syncExtras();
  }

  const grammarsChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(grammarsChanged);
  // Each extra project is noted, named on the status bar and reloaded like the open one (#336).
  const extraWatchers = new Map<string, vscode.Disposable>();
  function trackExtras(extras: readonly GrammarProject[]): void {
    // Which grammars are open decides the refusals shown, whether they are named, and FWMD's writing systems.
    render();
    extraChanges.sync(
      extras.map((p) => ({
        source: p.source,
        isStale: () => p.handle.isStale(),
        settled: (ms) => p.handle.settled(ms),
      })),
    );
    const open = new Set(extras.map((p) => p.source));
    for (const [source, w] of [...extraWatchers])
      if (!open.has(source)) {
        w.dispose();
        extraWatchers.delete(source);
      }
    for (const p of extras)
      if (!extraWatchers.has(p.source))
        extraWatchers.set(
          p.source,
          watchProjectFolder(
            p.source,
            context.globalStorageUri.fsPath,
            () => void extraChanges.check(),
          ),
        );
  }
  // Where file events are unreliable (WSL, network drives) a light look while the window has focus catches the rest.
  const pollExtras = (): vscode.Disposable => {
    const timer = setInterval(() => {
      if (vscode.window.state.focused) void extraChanges.check();
    }, POLL_MS);
    timer.unref();
    return { dispose: () => clearInterval(timer) };
  };

  /**
   * The open project and the extras as last synced (at start, when the setting changes, and at each
   * search), so a hover does no file check: what a span can be routed to (#21, #95).
   */
  async function currentCatalog(): Promise<CatalogProject[]> {
    await restoring;
    return registry.catalog();
  }

  /** The name, own file and index of a project (the open one when none is named). */
  function grammarOf(project?: string) {
    return registry.grammarOf(project);
  }

  /** What a routed search needs, or undefined when `vern.grammarProjects` adds no project to the open one. */
  async function routing(): Promise<Omit<RoutedSearchDeps, "sources"> | undefined> {
    await syncExtras();
    const catalog = await currentCatalog();
    if (catalog.length < 2) return undefined;
    const indexes = new Map<string, ProjectIndex>([
      ...registry.extras().map((p): [string, ProjectIndex] => [p.handle.cachedPath, p.index]),
    ]);
    const openIndex = session.index;
    const open = cachedPath();
    if (open && openIndex) indexes.set(open, openIndex);
    return {
      catalog,
      ...(open ? { defaultProject: open } : {}),
      depsFor: (project) => engineSession.searchDepsFor(project, indexes.get(project)),
    };
  }

  const engineHint = new EngineHint({
    show: (message) => {
      if (!hintItem) return;
      hintItem.text = "$(warning) Vern engine";
      hintItem.tooltip = `${message} Hover and cursor follow stay empty until the engine recovers; the Vern output channel has the details.`;
      hintItem.show();
    },
    hide: () => hintItem?.hide(),
  });
  context.subscriptions.push(
    vscode.commands.registerCommand("vern.showOutput", () => output.show(true)),
  );
  const defaultOf = () => {
    const open = cachedPath();
    return open ? { defaultProject: open } : {};
  };

  let lastQuiet: string | undefined;
  /** `engineFor` for work the user did not ask for (hover, cursor follow): a failure goes to the output channel, once. */
  /** Where the workspace's roots file for the project's default language is, when there is one. */
  function rootsFileOf(cached: string): string | undefined {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const lang = defaultTagOf(cached);
    if (!folder || !lang) return undefined;
    const path = rootsPath(folder, lang);
    return path.ok && existsSync(path.value) ? path.value : undefined;
  }

  /** The workspace's roots file for the project's default language, or undefined. */
  function rootsOf(cached: string) {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const lang = grammarOf(cached)
      ?.index.ws()
      .find((w) => w.kind === "vern" && w.isDefault)?.id;
    if (!folder || !lang) return undefined;
    const read = readRoots(folder, lang);
    return read.ok ? read.value : undefined;
  }

  const tellUnreadable = unreadableRoots(
    (m) => void vscode.window.showWarningMessage(m),
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
  );
  /** A roots file changed on disk: each running PanGloss whose roots it holds is sent what is there now. */
  const rootsOnDisk = (uri: vscode.Uri) => {
    void handleRootsOnDisk({
      folder: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      filePath: uri.fsPath,
      tellUnreadable,
      rootsCache,
      catalog: () => registry.catalog(),
      startedEngines: (catalog) => engineSession.startedEngines(catalog),
      langOf: defaultTagOf,
      analysis,
      recheckWords: () => words.rootsChanged(),
      sendRoots: (up) => {
        const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!folder) return Promise.resolve(false);
        return sendRoots(
          up,
          (cached) => {
            const lang = defaultTagOf(cached);
            const read = lang ? readRoots(folder, lang) : undefined;
            if (!read?.ok) return undefined;
            // PanGloss takes a document only under the grammar's own name.
            return read.value ?? emptyDocument(stemStore.nameOf(cached), "", null);
          },
          (p, notice, location) => lexiconNotices.set(p, notice, location),
        );
      },
      rootsTaken: () => rootsTaken(true),
      log: (line) => output.appendLine(line),
    });
  };
  context.subscriptions.push(
    watchPangloss(
      () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      "roots.*.json",
      rootsOnDisk,
      workspaceInputs.rootsWatchOptions({
        folder: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
        startedProjects: () =>
          engineSession.startedEngines(registry.catalog()).map((e) => e.project),
        langOf: defaultTagOf,
        fileDiffers: (folder, filePath) => {
          const catalog = registry.catalog();
          return rootsFileDiffers({
            folder,
            filePath,
            catalog,
            startedEngines: engineSession.startedEngines(catalog),
            langOf: defaultTagOf,
          });
        },
      }),
    ),
  );

  /**
   * The `.pangloss/word-lists.<language>.toml` files of the workspace's first folder (where Vern keeps them) for each
   * vernacular language of `cached`, as `wordLists` requests. A language with no file sends nothing; PanGloss refuses a
   * language the project does not hold, which the engine logs.
   */
  function wordListsOf(cached: string): WordListsRequest[] {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!folder) return [];
    const tags = registry.catalog().find((c) => c.project === cached)?.vernacular;
    return [...new Set(tags ?? [])].flatMap((tag): WordListsRequest[] => {
      const path = wordListPath(folder, tag);
      try {
        const document = readFileSync(path, "utf8");
        workspaceInputs.noteListSent(path, document, cached);
        return [{ document }];
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT")
          workspaceInputs.noteListSent(path, undefined, cached);
        else
          output.appendLine(`Vern: could not read the ${tag} word lists: ${(e as Error).message}`);
        return [];
      }
    });
  }

  /**
   * The `.pangloss/text-policy.<language>.toml` files of the workspace's first folder for these vernacular tags, as
   * `textPolicy` `set` requests, read fresh from disk (the default language's file last: PanGloss holds one policy and
   * a file naming no language would otherwise replace it).
   */
  function textPolicyFor(
    tags: readonly string[],
    defaultTag: string | undefined,
  ): TextPolicyRequest[] {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!folder) return [];
    return textPolicyRequests(folder, tags, defaultTag, (m) => output.appendLine(`Vern: ${m}`));
  }

  /** One project's own default vernacular tag (the file that goes last), never the open project's. */
  function defaultTagOf(cached: string): string | undefined {
    return grammarOf(cached)
      ?.index.ws()
      .find((w) => w.kind === "vern" && w.isDefault)?.id;
  }

  function textPolicyOf(cached: string): TextPolicyRequest[] {
    const tags = registry.catalog().find((c) => c.project === cached)?.vernacular;
    return textPolicyFor(tags ?? [], defaultTagOf(cached));
  }

  async function quietEngine(project?: string): Promise<PanGlossEngine | undefined> {
    const r = await engineFor(project);
    if (r.ok) {
      lastQuiet = undefined;
      engineHint.recovered();
      return r.value;
    }
    if (r.error.code !== "no_binary" && r.error.message !== lastQuiet)
      output.appendLine(`Vern: ${r.error.message}`);
    lastQuiet = r.error.message;
    // no_binary was already shown while the binary was prepared; no_project is not a broken engine.
    if (r.error.code !== "no_binary" && r.error.code !== "no_project")
      engineHint.failed(r.error.message);
    return undefined;
  }

  /** `engineFor`, telling the user about a failure with a popup. */
  async function ensureEngine(project?: string): Promise<PanGlossEngine | undefined> {
    const r = await engineFor(project);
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
    {
      dispose: () => {
        for (const w of extraWatchers.values()) w.dispose();
      },
    },
    { dispose: () => void engineSession.dispose() },
    // `vern.pickProject` takes an optional `{ path }` (or `{ backup }`, a .fwbackup to unpack) so tests can skip the QuickPick.
    vscode.commands.registerCommand(
      "vern.pickProject",
      async (arg?: { path?: string; backup?: string }) => {
        const pick = await pickProject(arg);
        if (!pick || !(await openPicked(pick))) return undefined;
        // The previous project's serve stays resident until idle or evicted, so going back to it is instant.
        render();
        notifyUnsaved((m) => vscode.window.showInformationMessage(m));
        return pick;
      },
    ),
    vscode.commands.registerCommand("vern.addProject", addProject),
    vscode.commands.registerCommand("vern.removeProject", removeProject),
    vscode.commands.registerCommand("vern.closeProject", closeProject),
    vscode.commands.registerCommand("vern.reloadProject", async () => {
      await syncExtras();
      const extras = registry.extras();
      if (!session.project && extras.length === 0) {
        void vscode.window.showWarningMessage("Vern: no project is open. Run Pick Project first.");
        return;
      }
      // One click reloads every project that changed (all of them when none is noted), each waiting for its own
      // files to settle and each on its own: one that fails is named and does not skip the others (#336).
      const reports = await reloadChanged([
        ...(session.project
          ? [
              {
                source: session.project.sourcePath,
                state: session.change,
                reload: () => registry.reloadPrimary(),
              },
            ]
          : []),
        ...extras.map((p) => ({
          source: p.source,
          state: extraChanges.stateOf(p.source),
          reload: () =>
            extraChanges.reload(p.source, async () => {
              try {
                await registry.reloadExtra(p.source);
                return true;
              } catch (e) {
                void vscode.window.showErrorMessage(
                  `Vern: reload of ${names.label(p.source)} failed: ${String(e)}`,
                );
                return false;
              }
            }),
        })),
      ]);
      renderChanges();
      const problems = reloadProblems(reports, names.label);
      if (problems) void vscode.window.showWarningMessage(problems);
      if (reports.some((r) => r.attempt === "reloaded"))
        notifyUnsaved((m) => vscode.window.showInformationMessage(m));
    }),
  );

  // A changed binary, guess or pool setting takes effect at the next analysis, on a fresh pool.
  let settingsHandled: Promise<void> = Promise.resolve();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("vern.pangloss") && !e.affectsConfiguration("vern.engine"))
        return;
      output.appendLine(
        `settings event: ${["vern.pangloss", "vern.engine"].filter((k) => e.affectsConfiguration(k)).join(", ")}`,
      );
      if (e.affectsConfiguration("vern.pangloss.path")) panGloss.settingChanged();
      analysis?.invalidate();
      const handled = engineSession.settingsChanged().catch((err: unknown) => {
        const message = `Vern: could not apply the changed settings: ${err instanceof Error ? err.message : String(err)}`;
        output.appendLine(message);
        void vscode.window.showErrorMessage(message);
      });
      settingsHandled = Promise.all([settingsHandled, handled]).then(() => undefined);
    }),
  );
  // Serve limits come from `pangloss.config.json` (user scope and each workspace folder): re-read when one changes.
  const languages = createLanguageHost({
    index: () => session.index,
    folders: () => vscode.workspace.workspaceFolders?.map((f) => f.uri.fsPath) ?? [],
    userRoot: userConfigRoot(),
  });
  // The language sources are kept until a config file, a workspace folder or the project changes.
  const languagesChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(
    languagesChanged,
    projectChanged.event(() => {
      languages.invalidate();
      languagesChanged.fire();
    }),
  );
  const configChanged = () => {
    rootsCache.invalidate();
    languages.invalidate();
    languagesChanged.fire();
    openDocs.invalidate();
    void engineSession.configFilesChanged().then((reset) => reset && analysis?.invalidate());
  };
  const watchConfigFiles = (): vscode.Disposable[] => {
    const configWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(userConfigRoot()), CONFIG_FILE),
    );
    const workspaceWatcher = vscode.workspace.createFileSystemWatcher(`**/${CONFIG_FILE}`);
    for (const w of [configWatcher, workspaceWatcher]) {
      w.onDidChange(configChanged);
      w.onDidCreate(configChanged);
      w.onDidDelete(configChanged);
    }
    return [configWatcher, workspaceWatcher];
  };
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(configChanged));

  const editors = new Editors();
  context.subscriptions.push(editors);
  const stemStore: StemStoreDeps = {
    workspaceFolder: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    nameOf: (p) => grammarOf(p)?.name ?? basename(p, ".fwdata"),
    indexOf: (p) => grammarOf(p)?.index,
    sourceOf,
    engineFor: (p) => engineFor(p),
  };
  const stemSaveDeps = {
    engineFor: stemStore.engineFor,
    store: (p: string) => storeTarget(stemStore, p),
  };
  analysis = registerAnalysis(context, {
    editors,
    ensureEngine,
    quietEngine,
    readyEngine: (p) => engineSession.readyEngine(p ?? cachedPath()),
    writingSystems: (p) => engineSession.writingSystemsOf(p ?? cachedPath()),
    routing: async () => ({ catalog: await currentCatalog(), ...defaultOf() }),
    grammar: grammarOf,
    addedWords: (p) => {
      const cached = p ?? cachedPath();
      const got = cached ? rootsCache.get(cached) : undefined;
      return got
        ? { doc: got.doc, file: vscode.workspace.asRelativePath(got.path, false) }
        : undefined;
    },
    onRootsChanged: (p) => {
      const cached = p ?? cachedPath();
      if (cached) rootsCache.forget(cached);
    },
    editAddedWords: async (p) => {
      const cached = p ?? cachedPath();
      if (cached) await vscode.commands.executeCommand(EDIT_ADDED_COMMAND, cached);
    },
    updateAddedStem: async (id, p) => {
      const cached = p ?? cachedPath();
      if (!cached) return;
      const result = await runEditStemForm(stemSaveDeps, cached, id, {
        async pickClass(choices, currentIds) {
          const pick = await vscode.window.showQuickPick(
            choices.map((c) => {
              const isCurrent = currentIds.includes(c.signature.id);
              const sample = c.sampleRoots.length > 0 ? `e.g. ${c.sampleRoots.join(", ")}; ` : "";
              return {
                label: c.label,
                description: `${isCurrent ? "(current) " : ""}${sample}${c.entryCount} entries${c.checkedAgainstGrammar ? "" : `, ${UNCHECKED_NOTE}`}`,
                choice: c,
              };
            }),
            { placeHolder: "Word class of the added word" },
          );
          return pick?.choice;
        },
        askStem: ({ value, validate }) =>
          Promise.resolve(
            vscode.window.showInputBox({
              prompt: "Stem",
              value,
              validateInput: (s) => validate(s) ?? null,
            }),
          ),
        askGloss: ({ value }) =>
          Promise.resolve(vscode.window.showInputBox({ prompt: "Gloss (optional)", value })),
      });
      if (!result.ok) {
        void vscode.window.showWarningMessage(`Vern: ${result.error.message}`);
        return;
      }
      if (result.value.cancelled || result.value.unchanged) return;
      if (result.value.saved.applied.ok) lexiconNotices.set(cached, undefined);
      if (grammarOf(cached)) {
        await rootsTaken(true);
        analysis?.rootsChanged([cached]);
      }
      const notice = saveNotice(result.value.saved.applied, result.value.saved.fingerprint);
      if (notice) {
        output.appendLine(`Vern: ${notice}`);
        void vscode.window.showWarningMessage(`Vern: ${notice}`);
      }
    },
    removeAddedStem: async (id, p) => {
      const cached = p ?? cachedPath();
      if (!cached) return;
      const result = await removeStem(stemSaveDeps, cached, id);
      if (!result.ok) {
        void vscode.window.showWarningMessage(`Vern: ${result.error.message}`);
        return;
      }
      const { entry, removedSignatures, applied, fingerprint } = result.value;
      if (applied.ok) lexiconNotices.set(cached, undefined);
      if (grammarOf(cached)) {
        await rootsTaken(true);
        analysis?.rootsChanged([cached]);
      }
      const notice = saveNotice(applied, fingerprint);
      if (notice) {
        output.appendLine(`Vern: ${notice}`);
        void vscode.window.showWarningMessage(`Vern: ${notice}`);
      }
      const logUndoError = (err: unknown) =>
        output.appendLine(
          `Vern: could not undo removed added word: ${err instanceof Error ? err.message : String(err)}`,
        );
      void vscode.window
        .showInformationMessage(`Vern: removed added word "${entry.stem}".`, "Undo")
        .then(async (choice) => {
          if (choice !== "Undo") return;
          try {
            const back = await restoreStem(stemSaveDeps, cached, entry, removedSignatures);
            if (!back.ok) {
              void vscode.window.showWarningMessage(`Vern: ${back.error.message}`);
              return;
            }
            if (back.value.applied.ok) lexiconNotices.set(cached, undefined);
            if (grammarOf(cached)) {
              await rootsTaken(true);
              analysis?.rootsChanged([cached]);
            }
            const undoNotice = saveNotice(back.value.applied, back.value.fingerprint);
            if (undoNotice) {
              output.appendLine(`Vern: ${undoNotice}`);
              void vscode.window.showWarningMessage(`Vern: ${undoNotice}`);
            }
          } catch (err) {
            logUndoError(err);
          }
        }, logUndoError);
    },
    log: (line) => output.appendLine(line),
    session,
    languages,
    rpcCalls,
    openDocs,
    onProjectEvent: (l) => registry.onEvent(l),
    label: names.label,
    sharedLabel: names.shared,
  });

  const spellChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(
    spellChanged,
    projectChanged.event(() => spellChanged.fire()),
    engineReady.event(() => spellChanged.fire()),
  );
  const spellKeyboard = registerSpellKeyboard(context, {
    log: (line) => output.appendLine(line),
    onChange: () => void spell.refreshAll(),
  });
  /** A dictionary was added or `vern.spell.sources` changed: serves are handed the packs when they next start. */
  const dictionariesChanged = () => {
    void (async () => {
      // Packs are passed at serve start, so a changed set is a restart; old verdicts are not kept.
      spell.clearCaches();
      spellDictionaries?.dictionaries.store.refresh();
      for (const g of engineSession.loaded()) await engineSession.release(g.project);
      analysis?.invalidate();
      void spell.refreshAll();
    })();
  };
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.spell.sources")) dictionariesChanged();
    }),
  );
  registerSampleGrammar(context, { log: (line) => output.appendLine(line) });
  registerCspell(context, {
    vernacularLanguages: () => registry.catalog().flatMap((c) => c.vernacular),
  });
  spellDictionaries = registerSpellDictionaries(context, {
    log: (line) => output.appendLine(line),
    onChange: dictionariesChanged,
  });
  const dictionaryFeature = spellDictionaries;
  const shown = new ShownDocuments(editors);
  context.subscriptions.push(shown);
  registerTextPolicy(context, {
    workspaceFolder: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    defaultVernacular: () => session.index?.ws().find((w) => w.kind === "vern" && w.isDefault)?.id,
    vernaculars: () =>
      session.index
        ?.ws()
        .filter((w) => w.kind === "vern")
        .map((w) => w.id) ?? [],
    loadedEngines: () =>
      engineSession
        .startedEngines(registry.catalog())
        .map((e) => ({ ...e, defaultTag: defaultTagOf(e.project) })),
    engine: () => ensureEngine(),
    engineReady: engineReady.event,
    requestsFor: (tags, defaultTag) => textPolicyFor(tags, defaultTag),
    inputs: workspaceInputs,
    log: (line) => output.appendLine(line),
  });
  const spell = registerSpell(context, {
    listRefusals,
    inputs: workspaceInputs,
    shown,
    keyboard: spellKeyboard,
    dictionaries: spellDictionaries.dictionaries,
    offerDictionary: (tag) => dictionaryFeature.offer(tag),
    dictionaryFlag: () => engineSession.dictionaryFlag(),
    analysis: () => analysis,
    languages,
    routing: async () => ({ catalog: await currentCatalog(), ...defaultOf() }),
    openDocs,
    onLanguagesChange: languagesChanged.event,
    quietEngine,
    hasProject: () => session.project !== undefined && session.index !== undefined,
    defaultVernacular: () => session.index?.ws().find((w) => w.kind === "vern" && w.isDefault)?.id,
    vernacularLanguages: () => registry.catalog().flatMap((c) => c.vernacular),
    loadedEngines: () => engineSession.startedEngines(registry.catalog()),
    panglossBinary: () => resolveBinary(() => panGloss.resolution()),
    addedStems: stemStore,
    onEngineChange: spellChanged.event,
    log: (line) => output.appendLine(line),
  });

  const spellStatus = registerSpellStatus(context, {
    editors,
    spell,
    analysis: () => analysis,
    hasProject: () => session.project !== undefined && session.index !== undefined,
  });

  const languageLens = registerLanguageLens(context, {
    shown,
    analysis: () => analysis,
    languages,
    hasProject: () => session.project !== undefined && session.index !== undefined,
    writingSystems: () => wsOf(cachedPath()),
    onChange: languagesChanged.event,
    onAccepted: spell.onAccepted,
    openDocs,
  });

  // Restore the last project quietly; a failure shows once and the user can pick again.
  const lastPick = project();
  const restoring: Promise<unknown> = lastPick
    ? registry.restorePrimary(lastPick)
    : Promise.resolve();

  /** The engine on the cached copy (it screens and confirms) and the project's lexicon. */
  async function ensureSearch(): Promise<Result<WorkspaceDeps>> {
    await restoring;
    return engineSession.searchDepsFor(cachedPath(), session.index);
  }
  const search: SearchFeature = registerSearch(context, {
    editors,
    ensureSearch,
    ensureEngine: () => engineFor(),
    readyEngine: () => {
      const p = cachedPath();
      return p && engineSession.stateOf(p).kind === "ready"
        ? engineSession.pool()?.engine(p)
        : undefined;
    },
    suppliedLexicon: () => {
      const p = cachedPath();
      return p ? rootsOf(p) : undefined;
    },
    routing,
    session,
    label: names.label,
    openProjects: () => [...registry.snapshot().sources],
    onProjectEvent: (l) => registry.onEvent(l),
    restored: restoring,
    languages,
    keyboard: spellKeyboard,
    rpcCalls,
  });

  registerFwmd(context, {
    editors,
    openDocs,
    pickers: {
      grammars: async () => {
        await syncExtras();
        return pickerGrammars(await currentCatalog(), grammarOf, names);
      },
      engine: (p) => engineFor(p),
      costTable: async (engine, grammar) => {
        const lang = defaultTagOf(grammar.project);
        return lang ? spellKeyboard.costTable(engine, lang) : undefined;
      },
    },
    projectChosen: () => session.project !== undefined && session.index !== undefined,
    writingSystems: () => wsOf(cachedPath()),
    otherWritingSystems: () =>
      registry
        .extras()
        .map((p) => engineSession.writingSystemsOf(p.handle.cachedPath) ?? p.index.ws()),
    projectNames: () => [
      ...grammarLabels(
        [session.project?.cachedPath, ...registry.extras().map((p) => p.handle.cachedPath)].filter(
          (p) => p !== undefined,
        ),
      ).values(),
    ],
    onGrammarsChanged: grammarsChanged.event,
    onProjectChanged: projectChanged.event,
    restored: restoring,
    log: (line) => output.appendLine(line),
  });
  // Spell and hover read the extras as synced, so sync them now and when the setting changes (#95).
  const resync = () =>
    void syncExtras().then(
      () => engineReady.fire(),
      (e: unknown) => output.appendLine(`Vern: cannot open grammar projects: ${String(e)}`),
    );

  const statusItems = (): vscode.Disposable => {
    statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    statusItem.command = "vern.pickProject";
    changeItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 51);
    changeItem.command = "vern.reloadProject";
    hintItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49);
    hintItem.command = "vern.showOutput";
    const items = [statusItem, changeItem, hintItem];
    render();
    renderChanges();
    return {
      dispose: () => {
        for (const i of items) i.dispose();
        statusItem = changeItem = hintItem = undefined;
      },
    };
  };
  const syncScoped = () => registry.syncScoped();
  resync();
  const settingList = () =>
    vscode.workspace.getConfiguration("vern").get<string[]>("grammarProjects") ?? [];
  let seenList = settingList();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.grammarProjects")) {
        // Once per change, never at start: a closed workspace ignores the list, so say why nothing happened (#494).
        const before = seenList;
        seenList = settingList();
        if (closed() && addsEntry(before, seenList))
          void vscode.window
            .showInformationMessage(
              "Vern: the project is closed, so your added FieldWorks projects are not used. Pick a project to use them.",
              "Pick Project",
            )
            .then((pick) =>
              pick ? vscode.commands.executeCommand("vern.pickProject") : undefined,
            );
        syncScoped();
        resync();
      }
    }),
  );

  async function openPicked(path: string): Promise<boolean> {
    return registry.openPrimary(path);
  }

  /** "Close project": true when a project was closed, false when none was chosen. */
  async function closeProject(): Promise<boolean> {
    return registry.close();
  }

  /**
   * "Vern: Add Another FieldWorks Project" (#607): the list of Pick FieldWorks Project without the open ones. Only the
   * setting is written; the settings listener opens the project. `{ path }` skips the list, for tests.
   */
  async function addProject(arg?: { path?: string }): Promise<string | undefined> {
    return addAnotherProject(
      {
        isChosen: () => registry.isChosen(),
        chosen: project,
        pickProject: () =>
          vscode.commands.executeCommand<string | undefined>("vern.pickProject", arg),
        listed: listedProjects,
        open: () => registry.extras().map((p) => p.source),
        label: names.label,
        choose: async (exclude, unopened) =>
          chooseProject({ ...(await projectChoiceInput(addProjectUi)), exclude, unopened }),
        retry: resync,
        say: (message) => void vscode.window.showInformationMessage(message),
      },
      added,
      arg?.path,
    ).catch((e: unknown) => {
      settingRefused(e);
      return undefined;
    });
  }

  /** "Vern: Remove a FieldWorks Project": takes an added project out of the setting. `{ path }` skips the list. */
  async function removeProject(arg?: { path?: string }): Promise<string | undefined> {
    const listed = await addedNow();
    if (listed.length === 0) {
      void vscode.window.showInformationMessage(
        "Vern: there is no added FieldWorks project to remove.",
      );
      return undefined;
    }
    const path =
      arg?.path ??
      (
        await vscode.window.showQuickPick(
          listed.map((p) => ({ label: names.among(listed)(p), detail: p, path: p })),
          { placeHolder: "Remove a FieldWorks project from Vern (its files are not changed)" },
        )
      )?.path;
    if (!path) return undefined;
    try {
      await added.remove(path);
    } catch (e) {
      settingRefused(e);
      return undefined;
    }
    return path;
  }

  /** `project/` folders of downloaded samples: extension storage plus any folder a download was sent to (#296). */
  async function sampleProjectFolders(): Promise<string[]> {
    return installedSampleProjects([
      join(context.globalStorageUri.fsPath, "samples"),
      ...(context.globalState.get<string[]>(SAMPLE_ROOTS_KEY) ?? []),
    ]);
  }

  async function pickProject(arg?: {
    path?: string;
    backup?: string;
  }): Promise<string | undefined> {
    if (arg?.path) return arg.path;
    // `{ backup }` skips both dialogs, for tests (#307): the same unpack the "Open a FieldWorks backup…" row runs.
    if (arg?.backup) return openBackupFile(await projectChoiceInput(quickPickUi), arg.backup);
    return chooseProject(await projectChoiceInput(quickPickUi));
  }

  /** The rows "Vern: Pick FieldWorks Project" lists now, without showing the QuickPick. For tests. */
  async function projectChoices(): Promise<ProjectEntry[]> {
    let listed: ProjectEntry[] = [];
    await chooseProject(
      await projectChoiceInput({
        warn: async () => undefined,
        pick: async (projects) => {
          listed = [...projects];
          return undefined;
        },
        browse: async () => undefined,
        browseBackup: async () => undefined,
      }),
    );
    return listed;
  }

  async function projectChoiceInput(ui: ChoiceUi): Promise<ChoiceInput> {
    const cfg = vscode.workspace.getConfiguration("vern");
    return {
      configured: cfg.get<string>("projectsFolder") ?? "",
      platformDefault: defaultProjectsFolder(process.platform, process.env),
      remembered: context.globalState.get<string>(CHOSEN_FOLDER_KEY),
      samples: await sampleProjectFolders(),
      backups: backupsFolder,
      openBackup: unpackWithProgress,
      current: project(),
      // Extension state, not a setting: the person's settings are never written without being asked.
      remember: (folder) => context.globalState.update(CHOSEN_FOLDER_KEY, folder),
      ui,
    };
  }

  /** Unpacked FieldWorks backups: Vern's own copies, one folder per backup (#307). */
  const backupsFolder = join(context.globalStorageUri.fsPath, "backups");

  // A crash mid-unpack leaves a `.partial-*` folder; the next start with a project sweeps the old ones (#312).
  const sweepBackups = () => void sweepPartialBackups(backupsFolder).catch(() => undefined);

  const formatMegabytes = (bytes: number) =>
    bytes >= 1024 * 1024 * 1024
      ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
      : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;

  /** Projects open now (the picked one and the grammar projects): their copies are never removed. */
  const openProjectPaths = () => [
    ...(project() ? [project() as string] : []),
    ...registry.extras().map((p) => p.source),
  ];

  /**
   * "Vern: Remove Unpacked Backups...": lists each unpacked copy with its size and last use, removes the chosen ones.
   * `{ names }` skips the list, for tests. Returns what was removed and what was kept, and why.
   */
  async function removeUnpackedBackups(arg?: { names?: string[] }): Promise<RemoveResult> {
    const none: RemoveResult = { removed: [], kept: [] };
    let names = arg?.names;
    if (!names) {
      const copies = await listUnpackedBackups(backupsFolder);
      if (copies.length === 0) {
        void vscode.window.showInformationMessage("Vern: there are no unpacked backups to remove.");
        return none;
      }
      const open = openProjectPaths();
      const inUseNames = new Set<string>();
      for (const c of copies)
        if (await anyInside(open, join(backupsFolder, c.name))) inUseNames.add(c.name);
      const picked = await vscode.window.showQuickPick(
        copies.map((c) => {
          const inUse = inUseNames.has(c.name);
          return {
            label: c.file,
            description: `${formatMegabytes(c.bytes)}, last used ${c.lastUsed.toLocaleDateString()}${inUse ? " (open now, kept)" : ""}`,
            detail: c.name,
            name: c.name,
          };
        }),
        {
          canPickMany: true,
          placeHolder: "Remove unpacked backups (the .fwbackup files are not touched)",
        },
      );
      if (!picked || picked.length === 0) return none;
      names = picked.map((p) => p.name);
    }
    const result = await removeBackups(backupsFolder, names, openProjectPaths());
    if (!arg?.names) {
      void vscode.window.showInformationMessage(
        `Vern: removed ${result.removed.length} unpacked ${result.removed.length === 1 ? "backup" : "backups"}${result.kept.length > 0 ? `; kept ${result.kept.length} (${result.kept.map((k) => k.reason).join("; ")})` : ""}.`,
      );
    }
    return result;
  }
  context.subscriptions.push(
    vscode.commands.registerCommand("vern.removeBackups", removeUnpackedBackups),
  );

  const unpackWithProgress: ChoiceInput["openBackup"] = (file) =>
    Promise.resolve(
      vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Vern: unpacking a copy of ${basename(file)}`,
          cancellable: true,
        },
        (progress, token) => {
          const abort = new AbortController();
          token.onCancellationRequested(() => abort.abort(new Error("cancelled")));
          let shown = 0;
          return openBackup({
            file,
            root: backupsFolder,
            maxBytes:
              (vscode.workspace.getConfiguration("vern").get<number>("backup.maxUnpackedMB") ??
                4096) *
              1024 *
              1024,
            signal: abort.signal,
            onProgress: (done, total) => {
              const pct = total > 0 ? Math.floor((done / total) * 100) : 0;
              if (pct > shown) progress.report({ increment: pct - shown, message: `${pct}%` });
              shown = Math.max(shown, pct);
            },
          });
        },
      ),
    );

  const quickPickUi: ChoiceUi = {
    warn: async (message, ...buttons) => vscode.window.showWarningMessage(message, ...buttons),
    pick: async (projects, cur) => {
      // The one place a person chooses a project also lets them close it (#494) or add one beside it (#611).
      const rows: {
        label: string;
        description?: string;
        detail?: string;
        value?: unknown;
        command?: string;
      }[] = [...pickerRows(projects, cur), ...chosenRows(registry.isChosen())];
      const item = await vscode.window.showQuickPick(rows, {
        placeHolder: "Pick a FieldWorks project (read only)",
      });
      if (item?.command) {
        void vscode.commands.executeCommand(item.command);
        return undefined;
      }
      return item?.value as Awaited<ReturnType<ChoiceUi["pick"]>>;
    },
    browse: async () => {
      // A dialog that takes files and folders shows folders only on Linux and Windows, so the person says which.
      const file = "A project file (.fwdata)";
      const folder = "A project folder";
      const kind = await vscode.window.showQuickPick([file, folder], {
        placeHolder: "Browse for a FieldWorks project (read only)",
      });
      if (!kind) return undefined;
      return (
        await vscode.window.showOpenDialog({
          canSelectFiles: kind === file,
          canSelectFolders: kind === folder,
          canSelectMany: false,
          ...(kind === file ? { filters: { "FieldWorks project": ["fwdata"] } } : {}),
          openLabel: "Choose",
          title:
            kind === file
              ? "Choose a FieldWorks project (.fwdata file, read only)"
              : "Choose a FieldWorks project folder (read only)",
        })
      )?.[0]?.fsPath;
    },
    browseBackup: async () =>
      (
        await vscode.window.showOpenDialog({
          canSelectFiles: true,
          canSelectFolders: false,
          canSelectMany: false,
          filters: { "FieldWorks backup": ["fwbackup"] },
          openLabel: "Open a copy",
          title:
            "Open a FieldWorks backup (.fwbackup; Vern unpacks a copy, the backup is not changed)",
        })
      )?.[0]?.fsPath,
  };

  /** The same rows as Pick, without "Close": another project is added beside the chosen one. */
  const addProjectUi: ChoiceUi = {
    ...quickPickUi,
    pick: async (projects, cur) =>
      (
        await vscode.window.showQuickPick(pickerRows(projects, cur), {
          placeHolder: "Add another FieldWorks project (read only)",
        })
      )?.value,
  };

  /** PanGloss holds other roots: what was remembered about words is stale, and the views read it again. */
  async function rootsTaken(fromDisk = false): Promise<void> {
    rootsCache.invalidate();
    spell.clearCaches();
    void spell.refreshAll();
    if (fromDisk) words.rootsChanged();
    else await words.recheck();
  }

  const roots = registerRoots(context, {
    index: () => session.index,
    projectPath: project,
    cachedPath,
    stems: stemStore,
    lexiconTaken: (p) => lexiconNotices.set(p, undefined),
    accepted: () => rootsTaken(),
    label: names.label,
  });

  const words = registerWords(context, {
    editors,
    addRoots: roots.addMany,
    chosen: () => registry.isChosen(),
    search,
    languages,
    catalog: currentCatalog,
    defaultProject: cachedPath,
    engineFor,
    loadedEngine: (p) => engineSession.readyEngine(p),
    names,
    spell,
    dictionaryTags: () => spellDictionaries?.dictionaries.packs().map((p) => p.language) ?? [],
    dictionaryFlag: () => engineSession.dictionaryFlag(),
    engine: { epoch: () => engineSession.epoch, settled: () => engineSession.whenSettled() },
    onProjectEvent: (l) => registry.onEvent(l),
    log: (line) => output.appendLine(line),
  });

  registerWordReport(context, { editors, words, search, log: (line) => output.appendLine(line) });

  const rootFinder = registerRootFinder(context, {
    words,
    catalog: currentCatalog,
    defaultProject: cachedPath,
    engineFor: (p) => engineFor(p),
    nameOf: (p) => grammarOf(p)?.name ?? basename(p, ".fwdata"),
    label: names.label,
    sharedLabel: names.shared,
    indexOf: (p) => grammarOf(p)?.index,
    sourceOf,
    spell,
    lexiconNotices,
    onProjectEvent: (l) => registry.onEvent(l),
    rpcCalls,
    log: (line) => output.appendLine(line),
  });

  buildWord = registerBuildWord(context, {
    session,
    ensureEngine: () => engineFor(),
    readyEngine: () => engineSession.readyEngine(cachedPath()),
    writingSystems: () => engineSession.writingSystemsOf(cachedPath()),
    search,
    words,
    onProjectChanged: projectChanged.event,
    restored: restoring,
    rpcCalls,
  });

  interlinear = registerInterlinear(context, {
    hasProject: () => session.project !== undefined && session.index !== undefined,
    projectName: () =>
      session.project ? basename(session.project.sourcePath, ".fwdata") : undefined,
    languages,
    routing: async () => ({ catalog: await currentCatalog(), ...defaultOf() }),
    quietEngine,
    readyEngine: (p) => engineSession.readyEngine(p ?? cachedPath()),
    writingSystems: (p) => engineSession.writingSystemsOf(p ?? cachedPath()),
    grammar: grammarOf,
    sharedLabel: names.shared,
    // Reload and close already invalidate through registry.onInvalidate above, avoiding double runs.
    onProjectEvent: (l) =>
      registry.onEvent((e) => {
        if (e.kind !== "reloaded" && e.kind !== "closed") l(e);
      }),
    log: (line) => output.appendLine(line),
    rpcCalls,
  });

  // Last, so everything the start-up set touches (backupsFolder, the views) exists.
  syncScoped();

  return {
    apiVersion: 1,
    getPanGloss: () => panGloss.get(),
    onDidChangePanGloss: panGlossChanged.event,
    languages,
    projectChoices,
    globalStorage: context.globalStorageUri.fsPath,
    searchExamples: () => entryChoices(session.index, { sample: true }),
    searchState: () => search.state(),
    slowSearchParses: (ms) => {
      // A test hook: a production host ignores it.
      if (context.extensionMode === vscode.ExtensionMode.Test) search.slowParses(ms);
    },
    searchMorphemes: (params) => search.searchMorphemes(params),
    openMorphemePicker: (params) => {
      if (context.extensionMode === vscode.ExtensionMode.Test) search.openMorphemePicker(params);
    },
    wordsView: () => words.controller.view(),
    wordsMessage: () => words.message() as string | undefined,
    wordsSelection: () => words.selected(),
    wordsScans: () => words.scanCounts(),
    wordFlags: (project, word) => {
      const lang = words.controller.view().languages.find((l) => l.project === project);
      for (const g of lang?.groups ?? []) {
        const row = g.words.find((w) => w.word === word);
        if (row) return rowFlags(project, g.key, row.verdict);
      }
      return undefined;
    },
    wordWhy: (project, word) => {
      const verdict = words.controller.verdictOf(project, word);
      return verdict ? whyLines(verdict, word) : [];
    },
    wordPlaces: (project, word) => {
      const found = words.controller.wordform(project, word);
      return found ? placesOf(found) : [];
    },
    spellFindings: (uri) => spell.findings(uri),
    refreshSpell: () => spell.refreshAll(),
    spellStatusText: () => String(spellStatus.item.text),
    languageStatusText: () => languageLens.statusText(),
    languageStatusTooltip: () => languageLens.statusTooltip(),
    spellMarked: (uri) => spell.markedOf(uri),
    rootFinder: rootFinder.controller,
    buildWordState: () => buildWord?.state() ?? { availability: "no-project", affixes: [] },
    buildWordSetRoot: async (root) => {
      await buildWord?.setRoot(root);
    },
    buildWordSetAffixes: async (affixes) => {
      await buildWord?.setAffixes(affixes);
    },
    getProject: project,
    getIndex: () => session.index,
    get reloadPending() {
      return session.reloadPending || extraChanges.changes.length > 0;
    },
    checkForChanges: async () => {
      await session.checkForChanges();
      await extraChanges.check();
    },
    extraProjects: () =>
      registry.extras().map((p) => ({ source: p.source, cachedPath: p.handle.cachedPath })),
    rpcCalls,
    engineState,
    outputTrace: () => trace,
    settingsHandled: () => settingsHandled,
    loadedProjects: loadedStates,
    statusText: () => String(statusItem?.text ?? ""),
    statusTooltip: () => {
      const t = statusItem?.tooltip;
      return typeof t === "string" ? t : (t?.value ?? "");
    },
    projectScopedRunning: () => registry.scopedRunning,
    grammarChangeStatus: () => {
      const v = grammarChangeStatus(
        [
          ...(session.project
            ? [{ source: session.project.sourcePath, change: session.change }]
            : []),
          ...extraChanges.changes,
        ].map(({ source, change }) => ({ project: source, change, time: "" })),
      );
      return v ? { text: v.text, tooltip: v.tooltip } : undefined;
    },
    lastAnalysis: () => analysis?.lastAnalysis(),
    lastSelection: () => analysis?.lastSelection(),
  };
}

/** Where the user-scope `.pangloss/` is; tests point VERN_USER_CONFIG_ROOT at an empty directory so a developer's own ~/.pangloss cannot change a result. */
const userConfigRoot = () => process.env.VERN_USER_CONFIG_ROOT ?? homedir();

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
