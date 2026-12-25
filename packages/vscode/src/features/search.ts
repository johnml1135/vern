import {
  collectFiles,
  DEFAULT_FILE_LIMITS,
  DEFAULT_SEARCH_LIMITS,
  entryFromEngine,
  exportSearch,
  type FeatureAbbreviations,
  type FileCandidate,
  type FileOmissions,
  isSearchable,
  type LexiconDocument,
  needsTrace,
  type Occurrence,
  type PanGlossEngine,
  parseQueryText,
  type Result,
  type RoutedSearchDeps,
  type SearchLimits,
  type SourceFile,
  type StreamControl,
  type StreamProgress,
  searchFiles,
  searchFilesRouted,
  searchMostFrequent,
  searchWorkspaceStream,
  searchWorkspaceStreamRouted,
  supportsOp,
  traceHits,
  vernacularFilter,
  type WorkspaceDeps,
  type WorkspaceOutcome,
  withoutProjects,
  wsInfoFromReady,
} from "@vern/engine";
import type { CodeExtractors, Diagnostic } from "@vern/extract";
import {
  type Api,
  type Handlers,
  type HostPush,
  type MorphemeSearchReply,
  type SearchState,
  splitQuery,
} from "@vern/ui/host";
import * as vscode from "vscode";
import { loadCodeExtractors } from "../code-extractors.ts";
import { EXTRACT_SOURCE, extractProblems } from "../extract-problems.ts";
import type { LanguageHost } from "../language-host.ts";
import { openPlace } from "../open-place.ts";
import type { ProjectEvent } from "../project-registry.ts";
import type { ProjectSession } from "../project-session.ts";
import { EXCLUDED_DIRS, isExcluded, isScannedPath, isVernData } from "../scan-paths.ts";
import { SearchController, searchEntryChoices } from "../search-controller.ts";
import { type WalkFs, walkFiles } from "../search-walk.ts";
import { TraceQueue } from "../trace-queue.ts";
import { pageRoot, wirePage } from "../webview-panel.ts";
import type { Editors } from "./editors.ts";
import type { SpellKeyboardFeature } from "./spell-keyboard.ts";

export interface SearchDeps {
  editors: Editors;
  /** The engine (screens and confirms) and lexicon for the open project, or why there are none. */
  ensureSearch(): Promise<Result<WorkspaceDeps>>;
  /** Full engine handle for `lexiconSearch` and `inventory` (`featureAbbreviations`). */
  ensureEngine?(): Promise<Result<PanGlossEngine>>;
  /** Returns the open project's engine only when it is already ready (never spawns `serve`). */
  readyEngine?(): PanGlossEngine | undefined;
  /** Supplied/Added stems (`LexiconDocument`) for hydrating Added-stem chips past PanGloss's 500-root search limit. */
  suppliedLexicon?: () => LexiconDocument | undefined;
  /**
   * When more than one project is configured (`vern.grammarProjects`): the catalog, default and
   * per-project deps a routed search needs, less the file sources the feature supplies. Undefined:
   * the open project alone (`ensureSearch`).
   */
  routing(): Promise<Omit<RoutedSearchDeps, "sources"> | undefined>;
  session: ProjectSession;
  /** What to call a project, by its copy or its own file (`ProjectNames`). */
  label(project: string): string;
  /** The source files of the projects open now: the chosen one and the added ones, as last synced. */
  openProjects(): string[];
  /** Typed project lifecycle events from `ProjectRegistry`. */
  onProjectEvent: (listener: (event: ProjectEvent) => void) => vscode.Disposable;
  /** The restore of the last project at start-up has ended. */
  restored: Promise<unknown>;
  /** Language per span from every declared source (#20). */
  languages: LanguageHost;
  /** Active keyboard cost table provider for fuzzy morpheme search scoring. */
  keyboard?: SpellKeyboardFeature;
  rpcCalls: (keyof Api)[];
}

export interface SearchFeature {
  state(): SearchState;
  /** Test only: each untraced parse of the next searches waits this long (ms), so a test can watch a slow search. 0 ends it. */
  slowParses(ms: number): void;
  /** Run a Find a Morpheme search directly (for tests). */
  searchMorphemes(params: Api["search.morphemes"]["params"]): Promise<MorphemeSearchReply>;
  /** Test only: seed and open the Search view's MorphemePicker dropdown for screenshots. */
  openMorphemePicker(params: Api["search.morphemes"]["params"] | undefined): void;
  /** Forgets the last search: its results, its places and its Problems. For a reload of the grammar (#327). */
  reset(): void;
  /**
   * A morpheme search over files already read (the word report's optional section), routed like the search view
   * but touching none of its state: no Problems, no result map. Uses the router when several projects are configured, else the open project.
   */
  morphemeWords(
    text: string,
    files: SourceFile[],
    uris: ReadonlyMap<string, vscode.Uri>,
    signal: AbortSignal,
    onProgress?: (p: StreamProgress) => void,
  ): Promise<Result<WorkspaceOutcome>>;
  /**
   * The same files with the uri each was read from, for views that open a place in one (the Words view). It
   * leaves the search view's own file map alone.
   */
  workspace(
    signal: AbortSignal,
    /** Read only these files (fsPaths); the others are neither read nor listed. */
    only?: ReadonlySet<string>,
  ): Promise<
    | {
        files: SourceFile[];
        omitted: FileOmissions;
        uris: ReadonlyMap<string, vscode.Uri>;
        code: CodeExtractors;
      }
    | undefined
  >;
  /** Would a search read this file: a searchable extension, in a workspace folder, outside node_modules, .git and build output. */
  isScanned(uri: vscode.Uri, directory?: boolean): boolean;
}

/** The sidebar view the search page lives in (`contributes.views`). */
export const SEARCH_VIEW = "vern.searchView";

const COMMAND = "vern.searchMorphemes";
/** The limits as the person set them (`vern.search.*`); read at the start of each run. */
export function searchLimits(): SearchLimits {
  const cfg = vscode.workspace.getConfiguration("vern");
  const n = (key: string, fallback: number) => {
    const v = cfg.get<number>(`search.${key}`);
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  return {
    maxFiles: n("maxFiles", DEFAULT_SEARCH_LIMITS.maxFiles),
    maxFileBytes: Math.round(n("maxFileSizeMB", DEFAULT_SEARCH_LIMITS.maxFileBytes / 1e6) * 1e6),
    maxWordforms: n("maxWordforms", DEFAULT_SEARCH_LIMITS.maxWordforms),
  };
}

/** The globs a person excluded in `files.exclude` and `search.exclude` (a `when` clause is not read). */
function excludeGlobs(folder: vscode.Uri): string[] {
  const out: string[] = [];
  for (const section of ["files", "search"]) {
    const map =
      vscode.workspace.getConfiguration(section, folder).get<Record<string, unknown>>("exclude") ??
      {};
    for (const [glob, on] of Object.entries(map)) if (on === true) out.push(glob);
  }
  return out;
}

/** A VS Code folder as the walk's file system. */
function walkFs(root: vscode.Uri): WalkFs {
  const decoder = new TextDecoder("utf-8");
  return {
    async list(dir) {
      const entries = await vscode.workspace.fs.readDirectory(
        dir === "" ? root : vscode.Uri.joinPath(root, dir),
      );
      return (
        entries
          // A linked folder could lead back into the tree; a linked file is read.
          .filter(([, t]) => !(t & vscode.FileType.Directory && t & vscode.FileType.SymbolicLink))
          .map(([name, t]) => ({ name, dir: (t & vscode.FileType.Directory) !== 0 }))
      );
    },
    async text(path) {
      try {
        return decoder.decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, path)));
      } catch {
        return undefined;
      }
    },
  };
}
/** More than this in one file is noise; the first ones say what is wrong. */
const MAX_PROBLEMS_PER_FILE = 50;
const LAST_QUERY = "vern.search.lastQuery";
/** The project the last query was run in (its source file). */
const LAST_QUERY_PROJECT = "vern.search.lastQueryProject";

/** Morpheme search (#11): a command with a query input, and a results page with cancel in the Vern sidebar. */
export function register(context: vscode.ExtensionContext, deps: SearchDeps): SearchFeature {
  let view: vscode.WebviewView | undefined;
  /** The files of the last run, by the name the engine reported, so a click can open one. */
  let uris = new Map<string, vscode.Uri>();
  /** Files of the current run that are open in an editor (the only ones shown in Problems). */
  let openPaths = new Set<string>();
  /** Files whose problems this run put in Problems; the results list the rest. */
  const shown = new Set<string>();
  // Grammars load per language on first use, from dist/grammars next to extension.cjs.
  const code = loadCodeExtractors(context.extensionPath);
  // Extractor problems for files read by a search; cleared when the file changes or closes.
  const problems = vscode.languages.createDiagnosticCollection("vern-extract");

  /** The folder the next search reads; undefined is every workspace folder. */
  let scope: vscode.Uri | undefined;

  /**
   * The searchable files as candidates, one directory listing at a time (the walk honours `files.exclude`,
   * `search.exclude` and `.gitignore`), then the open documents the walk did not meet. An open document's text
   * (unsaved edits included) stands in for its disk copy. The map and set it fills are only paths; the text of a
   * file is read when the consumer asks, so nothing here holds the corpus.
   */
  async function* candidatesOf(
    signal: AbortSignal,
    into: { uris: Map<string, vscode.Uri>; open: Set<string> },
    only?: ReadonlySet<string>,
  ): AsyncGenerator<FileCandidate> {
    const openDocs = new Map<string, vscode.TextDocument>();
    for (const d of vscode.workspace.textDocuments) {
      if (d.uri.scheme === "file" && !d.isClosed && isSearchable(d.fileName, d.languageId)) {
        openDocs.set(d.uri.toString(), d);
      }
    }
    const walked = new Set<string>();
    const useIgnoreFiles = vscode.workspace
      .getConfiguration("search")
      .get<boolean>("useIgnoreFiles", true);
    const inScope = (uri: vscode.Uri) =>
      scope === undefined ||
      uri.fsPath === scope.fsPath ||
      uri.fsPath.startsWith(scope.fsPath + (scope.fsPath.endsWith("/") ? "" : "/")) ||
      uri.fsPath.startsWith(`${scope.fsPath}\\`);

    async function* candidate(uri: vscode.Uri): AsyncGenerator<FileCandidate> {
      if (only && !only.has(uri.fsPath)) return;
      // The walk skips the folder, but not when the folder searched is inside it.
      if (isVernData(vscode.workspace.asRelativePath(uri, false))) return;
      const path = vscode.workspace.asRelativePath(uri, true);
      const doc = openDocs.get(uri.toString());
      let size: number;
      try {
        // An open buffer's size is its text's; a disk file's is stat'd, so an over-size one is never read.
        size = doc ? Buffer.byteLength(doc.getText()) : (await vscode.workspace.fs.stat(uri)).size;
      } catch {
        return; // gone since the listing
      }
      yield {
        path,
        size,
        ...(doc ? { languageId: doc.languageId } : {}),
        async read() {
          const text = doc
            ? doc.getText()
            : new TextDecoder("utf-8").decode(await vscode.workspace.fs.readFile(uri));
          into.uris.set(path, uri);
          if (doc) into.open.add(path);
          return text;
        },
      };
    }

    const roots = scope ? [scope] : (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri);
    for (const root of roots) {
      const base = vscode.workspace.getWorkspaceFolder(root)?.uri ?? root;
      for await (const rel of walkFiles(walkFs(root), {
        excludeGlobs: excludeGlobs(base),
        skipDirs: EXCLUDED_DIRS,
        useIgnoreFiles,
        wanted: (path) => isSearchable(path),
        signal,
      })) {
        const uri = vscode.Uri.joinPath(root, rel);
        if (openDocs.has(uri.toString())) walked.add(uri.toString());
        yield* candidate(uri);
      }
    }
    for (const d of openDocs.values()) {
      if (signal.aborted) return;
      if (
        walked.has(d.uri.toString()) ||
        !inScope(d.uri) ||
        !vscode.workspace.getWorkspaceFolder(d.uri) ||
        isExcluded(vscode.workspace.asRelativePath(d.uri, true))
      )
        continue;
      // A saved document stands for its file: VS Code keeps one open after the file was deleted, and a deleted
      // file has no words. Unsaved text is the writer's own and is still read.
      if (!d.isDirty && d.uri.scheme === "file") {
        try {
          await vscode.workspace.fs.stat(d.uri);
        } catch {
          continue;
        }
      }
      yield* candidate(d.uri);
    }
  }

  /**
   * The searchable files read into memory, within the limits (reported, not silent), for the views that hold a
   * whole scan (Words, the word report). The search itself streams: see `candidatesOf`.
   */
  async function readFiles(
    signal: AbortSignal,
    track = true,
    only?: ReadonlySet<string>,
  ): Promise<{ files: SourceFile[]; omitted: FileOmissions; uris: Map<string, vscode.Uri> }> {
    const into = { uris: new Map<string, vscode.Uri>(), open: new Set<string>() };
    const { maxFiles, maxFileBytes } = searchLimits();
    const r = await collectFiles(
      candidatesOf(signal, into, only),
      { maxFiles, maxFileBytes, maxTotalBytes: DEFAULT_FILE_LIMITS.maxTotalBytes },
      { signal },
    );
    // A superseded or cancelled run must not replace the map a newer run built.
    if (track && !signal.aborted) {
      uris = into.uris;
      openPaths = into.open;
    }
    return { ...r, uris: into.uris };
  }

  /** Spans no project matched, per file of the current run: one info diagnostic per file (#21). */
  const unrouted = new Map<string, number>();

  function unroutedNote(spans: number): vscode.Diagnostic {
    const d = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 0),
      `${spans} span${spans === 1 ? "" : "s"} with no language, or in a language no Vern project has: skipped by the search.`,
      vscode.DiagnosticSeverity.Information,
    );
    d.source = EXTRACT_SOURCE;
    d.code = "vern.no-grammar";
    return d;
  }

  /** Files whose spans all went nowhere never reach `showProblems`; they still get their one note. */
  function showUnrouted(): void {
    for (const [path, n] of unrouted) {
      const uri = uris.get(path);
      if (!uri || !openPaths.has(path) || shown.has(path)) continue;
      shown.add(path);
      problems.set(uri, [unroutedNote(n)]);
    }
  }

  function showProblems(file: SourceFile, found: readonly Diagnostic[]): void {
    // Open files only: a search must not flood Problems with every file it read. The others are
    // counted in the results, with their names.
    const uri = uris.get(file.path);
    const skipped = unrouted.get(file.path) ?? 0;
    if (!uri || !openPaths.has(file.path) || (found.length === 0 && skipped === 0)) return;
    shown.add(file.path);
    const skippedNote = skipped ? [unroutedNote(skipped)] : [];
    problems.set(uri, [
      ...extractProblems(file.text, found.slice(0, MAX_PROBLEMS_PER_FILE)).map((p) => {
        const d = new vscode.Diagnostic(
          new vscode.Range(
            p.range.start.line,
            p.range.start.character,
            p.range.end.line,
            p.range.end.character,
          ),
          p.message,
          p.severity === "warning"
            ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Information,
        );
        d.source = EXTRACT_SOURCE;
        d.code = p.code;
        return d;
      }),
      ...skippedNote,
    ]);
  }

  const noProject = () => ({
    ok: false as const,
    error: { code: "no_project", message: "pick a FieldWorks project first" },
  });

  /** The projects open for the last search, by source file; undefined when there is no search to speak of. */
  let searched: string[] | undefined;
  /** The removed projects, by source file, that cleared the last search (#650). */
  let removed: string[] | undefined;

  const controller = new SearchController(
    async (text, signal, report) => {
      // The last search's row traces must not queue ahead of this search's parses in the serve (#284).
      traces.cancel();
      // The collection is this search's output: start empty so nothing stale outlives its search.
      problems.clear();
      shown.clear();
      unrouted.clear();
      searched = undefined;
      removed = undefined;
      const q = parseQueryText(text);
      if (!q.ok) return q;
      const routing = await deps.routing();
      // Taken before any further wait: a project added or removed from here on is told apart. `routing` has waited
      // for the start-up restore and the sync.
      if (!signal.aborted) searched = deps.openProjects();
      const search = routing ? undefined : await deps.ensureSearch();
      if (search && !search.ok) return search;
      const sources = await deps.languages.sourcesResolver();
      if (routing && !sources) return noProject();
      // Replaced while waiting: the maps and Problems below are the newer run's.
      if (signal.aborted) return { ok: false, error: { code: "cancelled", message: "cancelled" } };
      // The run's own map: the files are read as the search reaches them, so a click can open a hit at once.
      const into = { uris: new Map<string, vscode.Uri>(), open: new Set<string>() };
      uris = into.uris;
      openPaths = into.open;
      const limits = searchLimits();
      const candidates = candidatesOf(signal, into);
      // The run's own hook for tracing shown rows while it parses (#322); gone with the run.
      const control: StreamControl = {};
      live = { control, traced: 0 };
      signal.addEventListener("abort", () => {
        if (live?.control === control) live = undefined;
      });
      const shared = {
        control,
        signal,
        code,
        limits,
        onDiagnostics: showProblems,
        onProgress: (p: StreamProgress) =>
          report({
            progress: {
              files: p.files,
              wordforms: p.wordforms,
              screened: p.screened,
              confirmed: p.confirmed,
              maybe: p.maybe,
              ...(p.confirming ? { confirming: p.confirming } : {}),
            },
          }),
        onPartial: (partial: WorkspaceOutcome) => report({ partial }),
      } as const;
      const finish = (r: Result<WorkspaceOutcome>): Result<WorkspaceOutcome> =>
        r.ok
          ? {
              ok: true,
              value: {
                ...r.value,
                problemFiles: r.value.problemFiles.filter((p) => !shown.has(p)),
              },
            }
          : r;
      const sourcesOf = (file: SourceFile) =>
        (sources as NonNullable<typeof sources>)({
          path: uris.get(file.path)?.fsPath ?? file.path,
          text: file.text,
        });
      if (routing) {
        // The most frequent words when the word limit cuts (#282): a second pass reads the files again.
        const r = await searchMostFrequent(
          (extra) =>
            searchWorkspaceStreamRouted(
              { ...routing, sources: sourcesOf },
              q.value,
              extra.admit ? candidatesOf(signal, into) : candidates,
              { ...shared, ...extra, onUnrouted: (path, n) => unrouted.set(path, n) },
            ),
          limits.maxWordforms,
        );
        showUnrouted();
        return finish(r);
      }
      const vernacular = deps.session.index
        ?.ws()
        .filter((w) => w.kind === "vern")
        .map((w) => w.id);
      const r = await searchMostFrequent(
        (extra) =>
          searchWorkspaceStream(
            slowed((search as Extract<typeof search, { ok: true }>).value),
            q.value,
            extra.admit ? candidatesOf(signal, into) : candidates,
            {
              ...shared,
              ...extra,
              ...(vernacular?.length && sources
                ? { vernacular: vernacularFilter(vernacular, sourcesOf) }
                : {}),
            },
          ),
        limits.maxWordforms,
      );
      return finish(r);
    },
    () => void view?.webview.postMessage({ type: "vern.changed" } satisfies HostPush),
  );
  let seenCopy = deps.session.project?.cachedPath;
  let seenSource = deps.session.project?.sourcePath;
  let resetKey = 0;
  /** Counts the changes to another project, or to none. */
  let projectEpoch = 0;

  const setCurrentLabel = () => {
    const p = deps.session.project;
    const name = p ? deps.label(p.sourcePath) : undefined;
    if (name !== controller.state.project) controller.setProject(name);
  };

  /**
   * Reconciles live `session.project` identity before reading state or starting a run, closing any window between
   * a project mutation (e.g. a reload waiting for `engine.release`) and the following `ProjectEvent`.
   */
  const syncFromSession = () => {
    const p = deps.session.project;
    if (p?.cachedPath !== seenCopy) {
      if (seenCopy !== undefined || controller.state.status === "error") forget();
      seenCopy = p?.cachedPath;
    }
    if (p?.sourcePath !== seenSource) {
      if (seenSource !== undefined) {
        projectEpoch += 1;
        controller.otherProject();
      }
      seenSource = p?.sourcePath;
    }
    setCurrentLabel();
  };

  /** Handles typed lifecycle events from `ProjectRegistry`. */
  const handleProjectEvent = (e: ProjectEvent) => {
    if (e.kind === "opened") {
      if (e.newCopy !== undefined && seenCopy === e.newCopy && seenSource === e.source) return;
      if (e.oldCopy !== undefined && e.oldCopy === e.newCopy) return;
      const prevCopy = e.oldCopy ?? seenCopy;
      const prevSource = e.oldSource ?? seenSource;
      seenCopy = e.newCopy;
      seenSource = e.source;
      // Before the first project (a search run during the start-up restore) there is nothing of another to drop.
      if (prevCopy !== undefined || controller.state.status === "error") forget();
      if (prevSource !== undefined && prevSource !== e.source) {
        projectEpoch += 1;
        controller.otherProject();
      }
      controller.setProject(e.source ? deps.label(e.source) : undefined);
      return;
    }
    if (e.kind === "reloaded") {
      const isPrimary = e.source !== undefined && e.source === e.set.defaultSource;
      if (isPrimary && seenCopy === e.newCopy) {
        setCurrentLabel();
        return;
      }
      if (isPrimary) {
        seenCopy = e.newCopy;
        seenSource = e.source;
      }
      forget();
      if (e.set.defaultSource) controller.setProject(deps.label(e.set.defaultSource));
      return;
    }
    if (e.kind === "closed") {
      seenCopy = undefined;
      seenSource = undefined;
      forget();
      projectEpoch += 1;
      controller.otherProject();
      controller.setProject(undefined);
      return;
    }
    // Same-name disambiguation can flip when a sibling project is added or removed (#677, #702).
    setCurrentLabel();
    // A project was added or removed (#650, #651). If a finished routed search carries per-project totals,
    // remove only the gone project's hits and recompute; otherwise clear the whole result rather than state wrong numbers.
    const open = new Set(e.set.sources);
    const gone = searched?.filter((s) => !open.has(s)) ?? [];
    const { status, outcome } = controller.state;
    if (gone.length === 0 || status === "idle" || status === "cancelled") {
      controller.changed();
      return;
    }
    if (status === "done" && outcome) {
      const next = withoutProjects(outcome, new Set(gone));
      if (next) {
        traces.cancel();
        searched = searched?.filter((s) => open.has(s));
        removed = [...new Set([...(removed ?? []), ...gone])];
        controller.replaceOutcome(next);
        return;
      }
    }
    forget();
    removed = gone;
    controller.changed();
  };

  /** The projects open now that the shown search did not read. */
  function notSearched(): string[] {
    const { status } = controller.state;
    if (!searched || status === "idle" || status === "cancelled") return [];
    const read = new Set(searched);
    return deps
      .openProjects()
      .filter((s) => !read.has(s))
      .map(deps.label);
  }

  async function open(occurrence: Occurrence): Promise<void> {
    const uri = uris.get(occurrence.path);
    if (!uri) return;
    const range = new vscode.Range(
      occurrence.line,
      occurrence.column,
      occurrence.line,
      occurrence.column + (occurrence.end - occurrence.start),
    );
    await openPlace(deps.editors, uri, range);
  }

  /** Cached `inventory.featureAbbreviations` for the current open project copy; invalidated on `reset()`. */
  let cachedFeatureAbbrs:
    | { cachedPath: string; featureAbbreviations: FeatureAbbreviations | undefined }
    | undefined;
  let pickerSeed: Api["search.morphemes"]["params"] | undefined;

  async function featureAbbreviationsOf(
    engine: PanGlossEngine,
  ): Promise<FeatureAbbreviations | undefined> {
    const cachedPath = deps.session.project?.cachedPath;
    if (!cachedPath) return undefined;
    if (cachedFeatureAbbrs?.cachedPath === cachedPath)
      return cachedFeatureAbbrs.featureAbbreviations;
    if (!supportsOp(engine, "inventory")) return undefined;
    const inv = await engine.inventory();
    if (!inv.ok) return undefined;
    cachedFeatureAbbrs = {
      cachedPath,
      featureAbbreviations: inv.value.featureAbbreviations,
    };
    return inv.value.featureAbbreviations;
  }

  function showFullFeatureNamesSetting(): boolean {
    return vscode.workspace
      .getConfiguration("vern")
      .get<boolean>("morphemes.showFullFeatureNames", false);
  }

  function currentWs() {
    const ready = deps.readyEngine?.();
    return (
      (ready?.state.kind === "ready" ? wsInfoFromReady(ready.state) : undefined) ??
      deps.session.index?.ws()
    );
  }

  function enrichedState(): SearchState {
    const ws = currentWs();
    const abbrs =
      deps.session.project?.cachedPath &&
      cachedFeatureAbbrs?.cachedPath === deps.session.project.cachedPath
        ? cachedFeatureAbbrs.featureAbbreviations
        : undefined;
    const lacking = notSearched();
    // One added back is not removed any more.
    const open = new Set(deps.openProjects());
    const gone = (removed ?? []).filter((s) => !open.has(s)).map(deps.label);
    const hitProjects: Record<string, string> = {};
    for (const h of controller.state.outcome?.hits ?? [])
      if (h.project) hitProjects[h.project] ??= deps.label(h.project);
    return {
      ...controller.state,
      ...(Object.keys(hitProjects).length > 0 ? { hitProjects } : {}),
      ...(lacking.length > 0 ? { notSearched: lacking } : {}),
      ...(gone.length > 0 ? { removed: gone } : {}),
      ...(ws ? { ws } : {}),
      ...(abbrs ? { featureAbbreviations: abbrs } : {}),
      ...(pickerSeed ? { picker: pickerSeed } : {}),
      ...(deps.session.project ? { projectId: deps.session.project.sourcePath } : {}),
      resetKey,
      projectEpoch,
      showFullFeatureNames: showFullFeatureNamesSetting(),
    };
  }

  async function fullEngine(): Promise<Result<PanGlossEngine>> {
    if (deps.ensureEngine) return deps.ensureEngine();
    const s = await deps.ensureSearch();
    return s.ok ? { ok: true, value: s.value.engine as PanGlossEngine } : s;
  }

  async function searchMorphemes(
    params: Api["search.morphemes"]["params"],
  ): Promise<MorphemeSearchReply> {
    if (!deps.session.project) return { kind: "no-project" };
    const engRes = await fullEngine();
    if (!engRes.ok) {
      if (engRes.error.code === "no_project") return { kind: "no-project" };
      return { kind: "error", message: engRes.error.message };
    }
    const engine = engRes.value;
    if (typeof engine.lexiconSearch !== "function") {
      return { kind: "error", message: "this PanGloss does not support lexiconSearch" };
    }
    const featureAbbreviations = await featureAbbreviationsOf(engine);
    const ws = currentWs();
    const vernLang =
      ws?.find((w) => w.kind === "vern" && w.isDefault)?.id ??
      ws?.find((w) => w.kind === "vern")?.id;
    const costTable =
      vernLang && deps.keyboard ? await deps.keyboard.costTable(engine, vernLang) : undefined;
    const res = await engine.lexiconSearch(params.query, {
      ...(params.kind !== undefined ? { kind: params.kind } : {}),
      ...(params.category !== undefined ? { category: params.category } : {}),
      ...(params.slot !== undefined ? { slot: params.slot } : {}),
      ...(params.matchCase !== undefined ? { matchCase: params.matchCase } : {}),
      ...(params.wholeWord !== undefined ? { wholeWord: params.wholeWord } : {}),
      ...(params.limit !== undefined ? { limit: params.limit } : {}),
      ...(costTable !== undefined ? { costTable } : {}),
    });
    if (!res.ok) return { kind: "error", message: res.error.message };
    return {
      kind: "ok",
      outcome: res.value,
      ...(featureAbbreviations ? { featureAbbreviations } : {}),
    };
  }

  async function hydrateEntries(
    q: Api["search.entries"]["params"],
  ): Promise<Api["search.entries"]["result"]> {
    const epoch = projectEpoch;
    const index = deps.session.index;
    const supplied = deps.suppliedLexicon?.();
    // Placeholder sample chips and id hydration must not cold-start `serve`; reuse only an already-ready engine.
    if ("id" in q || "sample" in q) {
      const res = await searchEntryChoices(deps.readyEngine?.(), index, q, supplied);
      return epoch === projectEpoch ? res : null;
    }
    const engine = deps.session.project ? await fullEngine() : undefined;
    if (epoch !== projectEpoch) return null;
    const res = await searchEntryChoices(engine?.ok ? engine.value : undefined, index, q, supplied);
    return epoch === projectEpoch ? res : null;
  }

  const handlers: Handlers = {
    "search.current": () => {
      syncFromSession();
      return enrichedState();
    },
    "search.run": ({ query }) => {
      void runWithProgress(query);
      return null;
    },
    "search.scope": async ({ kind }) => {
      await chooseScope(kind);
      return null;
    },
    "search.cancel": () => {
      controller.cancel();
      return null;
    },
    "search.export": async ({ action }) => {
      await exportResults(action);
      return null;
    },
    "search.trace": async ({ hits }) => {
      await traceShown(hits);
      return null;
    },
    "search.entries": (q) => hydrateEntries(q),
    "search.morphemes": (params) => searchMorphemes(params),
    "entry.get": async ({ id }) => {
      const epoch = projectEpoch;
      const entry = await entryFromEngine(deps.readyEngine?.(), id, deps.session.index);
      return epoch === projectEpoch ? entry : undefined;
    },
    "occurrence.open": async ({ occurrence }) => {
      await open(occurrence);
      return null;
    },
  };
  /** Engine and lexicon of a hit's project, as the finished search used them. */
  const depsOfProject = async (project: string | undefined): Promise<Result<WorkspaceDeps>> => {
    const routing = await deps.routing();
    if (routing && project) return routing.depsFor(project);
    return deps.ensureSearch();
  };
  /** A VS Code cancellation token as an abort signal, so the engine's one cancel type serves both. */
  function tokenSignal(token: vscode.CancellationToken): AbortSignal {
    const c = new AbortController();
    if (token.isCancellationRequested) c.abort();
    else token.onCancellationRequested(() => c.abort());
    return c.signal;
  }
  /** Test only (`slowParses`): waits before each untraced parse so a test can see a slow search. */
  let parseDelayMs = 0;
  const slowed = (d: WorkspaceDeps): WorkspaceDeps =>
    parseDelayMs === 0
      ? d
      : {
          ...d,
          engine: new Proxy(d.engine, {
            get(target, key) {
              if (key === "readings")
                return async (...a: Parameters<typeof target.readings>) => {
                  await new Promise((r) => setTimeout(r, parseDelayMs));
                  return target.readings(...a);
                };
              const v = Reflect.get(target, key);
              return typeof v === "function" ? v.bind(target) : v;
            },
          }),
        };
  /** Traces go one after another, and a new search or a closed view cancels them (#284). */
  const traces = new TraceQueue();

  /**
   * Traces the finished search's hits that are named (their rows are shown), or all of them for an export (#284).
   * A new search, a cancel or a failed trace leaves the rest untraced; a hit never traced is shown without its morph line.
   */
  /** The running search's hook and how many hits it traced early; only the most recent run's. */
  let live: { control: StreamControl; traced: number } | undefined;
  /** Rows traced while a search runs, as the page asks (#322); a second cap here in case it asks more. */
  const LIVE_TRACE_MAX = 40;

  function traceShown(
    named?: readonly { wordform: string; project?: string }[],
    progress?: { onProgress(done: number, total: number): void; token: vscode.CancellationToken },
  ): Promise<void> {
    if (controller.state.status === "running") {
      // Shown rows are traced in the running search itself, between its parses (#322).
      const run = live;
      if (!run?.control.trace || !named) return Promise.resolve();
      const some = named.slice(0, Math.max(0, LIVE_TRACE_MAX - run.traced));
      run.traced += some.length;
      if (some.length === 0) return Promise.resolve();
      return run.control.trace(some).then(() => {
        if (live === run) controller.changed();
      });
    }
    return traces.run(async (queued) => {
      // The pass stops for the queue (a new search, a closed view) and for the toast's Cancel.
      const signal = progress ? AbortSignal.any([queued, tokenSignal(progress.token)]) : queued;
      const { status, outcome, query } = controller.state;
      if (status !== "done" || !outcome) return;
      const want = named
        ? new Set(named.map((h) => `${h.project ?? ""}\u0000${h.wordform}`))
        : undefined;
      const hits = outcome.hits.filter(
        (h) => needsTrace(h) && (!want || want.has(`${h.project ?? ""}\u0000${h.wordform}`)),
      );
      if (hits.length === 0) return;
      const q = parseQueryText(query);
      if (!q.ok) return;
      await traceHits(depsOfProject, q.value, hits, signal, progress?.onProgress);
      // Only the state the traces were made for is told of them.
      if (controller.state.outcome === outcome) controller.changed();
    });
  }

  /** Copies the listed hits as TSV, or saves them as CSV (#227). Only a finished search has an answer to export. */
  async function exportResults(action: "copy-tsv" | "save-csv"): Promise<void> {
    const { status, outcome } = controller.state;
    if (status !== "done" || !outcome) {
      void vscode.window.showInformationMessage("Vern: finish a search before exporting its hits.");
      return;
    }
    // The file lists every hit's morph line, not only the rows that were shown.
    if (outcome.hits.some(needsTrace)) {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Vern: tracing the hits to export",
          cancellable: true,
        },
        (reporter, token) => {
          let last = 0;
          return traceShown(undefined, {
            token,
            onProgress: (done, total) => {
              const pct = Math.floor((done / total) * 100);
              reporter.report({
                increment: pct - last,
                message: `${done.toLocaleString("en")} of ${total.toLocaleString("en")} (${pct}%)`,
              });
              last = pct;
            },
          });
        },
      );
      if (outcome.hits.some(needsTrace)) {
        // Cancel keeps what was traced; the file then has a morph line for those hits only.
        if (controller.state.outcome !== outcome) {
          void vscode.window.showInformationMessage(
            "Vern: the search changed before the export; export again.",
          );
          return;
        }
        const left = outcome.hits.filter(needsTrace).length;
        const pick = await vscode.window.showWarningMessage(
          `Vern: ${left.toLocaleString("en")} hits are not traced, so the file would lack their morph lines. Export anyway?`,
          { modal: false },
          "Export anyway",
        );
        if (pick !== "Export anyway") return;
      }
    }
    const rows = outcome.hits.filter((h) => h.answer !== "no").length;
    if (action === "copy-tsv") {
      await vscode.env.clipboard.writeText(exportSearch(outcome, "tsv"));
      void vscode.window.showInformationMessage(`Vern: copied ${rows} words as TSV.`);
      return;
    }
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const target = await vscode.window.showSaveDialog({
      title: "Vern: save the search hits as CSV",
      filters: { CSV: ["csv"] },
      ...(folder ? { defaultUri: vscode.Uri.joinPath(folder, "vern-search.csv") } : {}),
    });
    if (!target) return;
    await vscode.workspace.fs.writeFile(
      target,
      new TextEncoder().encode(exportSearch(outcome, "csv")),
    );
    void vscode.window.showInformationMessage(
      `Vern: saved ${rows} words to ${vscode.workspace.asRelativePath(target)}.`,
    );
  }

  /** Sets the folder the next search reads: all of the workspace, the active file's folder, or a chosen one. */
  async function chooseScope(kind: "workspace" | "current" | "pick"): Promise<boolean> {
    let next: vscode.Uri | undefined;
    if (kind === "current") {
      const file = deps.editors.active()?.document.uri;
      if (!file || file.scheme !== "file" || !vscode.workspace.getWorkspaceFolder(file)) {
        void vscode.window.showInformationMessage(
          "Vern: open a file in a workspace folder to search its folder.",
        );
        return false;
      }
      next = vscode.Uri.joinPath(file, "..");
    } else if (kind === "pick") {
      const picked = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        title: "Vern: folder to search",
        ...(vscode.workspace.workspaceFolders?.[0]
          ? { defaultUri: vscode.workspace.workspaceFolders[0].uri }
          : {}),
      });
      next = picked?.[0];
      if (!next) return false;
    }
    setScope(next);
    return true;
  }

  function setScope(uri: vscode.Uri | undefined): void {
    scope = uri;
    controller.setScope(uri ? vscode.workspace.asRelativePath(uri, true) : undefined);
  }

  const page = {
    dir: "search",
    script: "search",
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
          if (view === v) {
            view = undefined;
            traces.cancel();
          }
        },
        undefined,
        context.subscriptions,
      );
    },
  };

  /** The notification's Cancel and the page's Cancel stop the same run. */
  function runWithProgress(query: string): Thenable<void> {
    void context.workspaceState.update(LAST_QUERY, query);
    void context.workspaceState.update(LAST_QUERY_PROJECT, deps.session.project?.sourcePath);
    syncFromSession();
    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Vern: searching morphemes",
        cancellable: true,
      },
      async (progress, token) => {
        const sub = token.onCancellationRequested(() => controller.cancel());
        try {
          await controller.start(query, (p) =>
            progress.report({
              message: p.confirming
                ? `parsing ${p.confirming.done} of ${p.confirming.total} words`
                : `${p.files} files, ${p.wordforms} words, ${p.screened} screened`,
            }),
          );
        } finally {
          sub.dispose();
        }
      },
    );
  }

  function forget(): void {
    // Rows of the old outcome still waiting for their trace must not be parsed with the new grammar.
    traces.cancel();
    searched = undefined;
    removed = undefined;
    controller.reset();
    cachedFeatureAbbrs = undefined;
    pickerSeed = undefined;
    resetKey += 1;
    uris = new Map();
    openPaths = new Set();
    shown.clear();
    unrouted.clear();
    problems.clear();
    void view?.webview.postMessage({ type: "vern.changed" } satisfies HostPush);
  }

  /** The last query to offer again, without the entries of a project that is no longer the open one (#644). */
  function lastQuery(): string {
    const query = context.workspaceState.get<string>(LAST_QUERY, "");
    const same =
      context.workspaceState.get<string>(LAST_QUERY_PROJECT) === deps.session.project?.sourcePath;
    return same ? query : splitQuery(query).free;
  }

  context.subscriptions.push(
    problems,
    deps.onProjectEvent(handleProjectEvent),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.morphemes.showFullFeatureNames")) {
        void view?.webview.postMessage({ type: "vern.changed" } satisfies HostPush);
      }
    }),
    vscode.window.registerWebviewViewProvider(SEARCH_VIEW, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length > 0) problems.delete(e.document.uri);
    }),
    vscode.workspace.onDidCloseTextDocument((d) => problems.delete(d.uri)),
    // VS Code keeps a document loaded for a while after its editor closes, so its close event is
    // late; the tab closing is the moment the file stops being open for the user.
    vscode.window.tabGroups.onDidChangeTabs((e) => {
      for (const tab of e.closed)
        if (tab.input instanceof vscode.TabInputText) problems.delete(tab.input.uri);
    }),
    vscode.commands.registerCommand("vern.searchMorphemesInFolder", async (uri?: vscode.Uri) => {
      // From the Explorer: the clicked folder. From the palette: the active file's folder.
      if (uri instanceof vscode.Uri) setScope(uri);
      else if (!(await chooseScope("current"))) return undefined;
      return vscode.commands.executeCommand(COMMAND);
    }),
    vscode.commands.registerCommand(COMMAND, async (arg?: { query?: string }) => {
      const query =
        arg?.query ??
        (await vscode.window.showInputBox({
          title: "Vern: Search Morphemes",
          prompt:
            "Items: a gloss (AV), root.class:Category, entry:ID or msa:ID. Separate several with | (any of them). Or paste a JSON query.",
          value: lastQuery(),
          ignoreFocusOut: true,
        }));
      if (query === undefined || query.trim() === "") return undefined;
      // Reveal the sidebar view so its page is there to show the run. An open view is shown without
      // taking focus. The first time, the reveal command hands the view focus, so the run starts at
      // once: the page loads to a running search and keeps the cursor out of the query box.
      const reveal = view
        ? view.show(true)
        : vscode.commands.executeCommand(`${SEARCH_VIEW}.focus`);
      const run = runWithProgress(query);
      await reveal;
      await run;
      return controller.state;
    }),
  );
  // The page may have loaded during the restore: tell it the project's name now (#647).
  void deps.restored.then(syncFromSession);
  return {
    slowParses: (ms) => {
      parseDelayMs = ms;
    },
    searchMorphemes,
    openMorphemePicker(params) {
      pickerSeed = params;
      void view?.webview.postMessage({ type: "vern.changed" } satisfies HostPush);
    },
    state: () => enrichedState(),
    reset: forget,
    async morphemeWords(text, files, read, signal, onProgress) {
      const q = parseQueryText(text);
      if (!q.ok) return q;
      const sources = await deps.languages.sourcesResolver();
      if (!sources) return noProject();
      const sourcesOf = (file: SourceFile) =>
        sources({ path: read.get(file.path)?.fsPath ?? file.path, text: file.text });
      const routing = await deps.routing();
      if (routing)
        return searchFilesRouted({ ...routing, sources: sourcesOf }, q.value, files, {
          signal,
          code,
          ...(onProgress ? { onProgress } : {}),
        });
      const search = await deps.ensureSearch();
      if (!search.ok) return search;
      const vernacular = deps.session.index
        ?.ws()
        .filter((w) => w.kind === "vern")
        .map((w) => w.id);
      return searchFiles(search.value, q.value, files, {
        signal,
        code,
        ...(onProgress ? { onProgress } : {}),
        ...(vernacular?.length ? { vernacular: vernacularFilter(vernacular, sourcesOf) } : {}),
      });
    },
    async workspace(signal, only) {
      const { files, omitted, uris: read } = await readFiles(signal, false, only);
      return { files, omitted, uris: read, code };
    },
    isScanned: (uri, directory = false) =>
      uri.scheme === "file" &&
      vscode.workspace.getWorkspaceFolder(uri) !== undefined &&
      isScannedPath(vscode.workspace.asRelativePath(uri, true), directory),
  };
}
