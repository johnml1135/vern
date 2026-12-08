import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import {
  collectFiles,
  DEFAULT_FILE_LIMITS,
  type FileCandidate,
  type FileOmissions,
  isSearchable,
  type Occurrence,
  parseQueryText,
  type Result,
  type RoutedSearchDeps,
  SEARCHABLE_EXTENSIONS,
  type SourceFile,
  searchWorkspace,
  searchWorkspaceRouted,
  type WorkspaceDeps,
} from "@vern/engine";
import type { Diagnostic } from "@vern/extract";
import { type Api, createRpcServer, type Handlers, type SearchState } from "@vern/ui/host";
import * as vscode from "vscode";
import { loadCodeExtractors } from "../code-extractors.ts";
import { EXTRACT_SOURCE, extractProblems } from "../extract-problems.ts";
import { webviewHtml } from "../html.ts";
import type { LanguageHost } from "../language-host.ts";
import type { ProjectSession } from "../project-session.ts";
import { SearchController } from "../search-controller.ts";

export interface SearchDeps {
  /** The engine, screen and lexicon for the open project, or why there are none. */
  ensureSearch(): Promise<Result<WorkspaceDeps>>;
  /**
   * When more than one project is configured (`vern.grammarProjects`): the catalog, default and
   * per-project deps a routed search needs, less the file sources the feature supplies. Undefined:
   * the open project alone (`ensureSearch`).
   */
  routing(): Promise<Omit<RoutedSearchDeps, "sources"> | undefined>;
  session: ProjectSession;
  /** Language per span from every declared source (#20). */
  languages: LanguageHost;
  rpcCalls: (keyof Api)[];
}

export interface SearchFeature {
  state(): SearchState;
}

const COMMAND = "vern.searchMorphemes";
const EXCLUDED_DIRS = ["node_modules", ".git", "dist", "out", ".vscode-test"];
const EXCLUDE = `**/{${EXCLUDED_DIRS.join(",")}}/**`;
const LISTING_CAP = DEFAULT_FILE_LIMITS.maxFiles * 5;
/** The same exclusion for a path (an open document the glob did not filter). */
const isExcluded = (path: string): boolean =>
  path.split(/[\\/]/).some((seg) => EXCLUDED_DIRS.includes(seg));
/** More than this in one file is noise; the first ones say what is wrong. */
const MAX_PROBLEMS_PER_FILE = 50;
const LAST_QUERY = "vern.search.lastQuery";

/** Morpheme search (#11): a command with a query input, and a results page with cancel. */
export function register(context: vscode.ExtensionContext, deps: SearchDeps): SearchFeature {
  let panel: vscode.WebviewPanel | undefined;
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

  /**
   * The workspace's searchable files, within the engine's limits (reported, not silent). An open
   * document's text (unsaved edits included) stands in for its disk copy; open documents the listing
   * missed are added. Open documents are subject to the same exclusions and limits.
   */
  async function readFiles(
    signal: AbortSignal,
  ): Promise<{ files: SourceFile[]; omitted: FileOmissions }> {
    const glob = `**/*.{${SEARCHABLE_EXTENSIONS.join(",")}}`;
    // Listing is cheap; the limits apply when reading, so the overflow can be counted.
    const found = await vscode.workspace.findFiles(glob, EXCLUDE, LISTING_CAP + 1);
    const open = new Map<string, vscode.TextDocument>();
    for (const d of vscode.workspace.textDocuments) {
      if (d.uri.scheme === "file" && !d.isClosed && isSearchable(d.fileName, d.languageId)) {
        open.set(d.uri.toString(), d);
      }
    }
    const listed = new Set(found.map((u) => u.toString()));
    const extra = [...open.values()]
      .filter(
        (d) =>
          !listed.has(d.uri.toString()) &&
          vscode.workspace.getWorkspaceFolder(d.uri) &&
          !isExcluded(vscode.workspace.asRelativePath(d.uri, true)),
      )
      .map((d) => d.uri);
    const next = new Map<string, vscode.Uri>();
    const nextOpen = new Set<string>();
    const decoder = new TextDecoder("utf-8");
    const candidates: FileCandidate[] = [];
    for (const uri of [...found, ...extra]) {
      if (signal.aborted) break;
      const path = vscode.workspace.asRelativePath(uri, true);
      const doc = open.get(uri.toString());
      let size: number;
      try {
        // An open buffer's size is its text's; a disk file's is stat'd, so an over-size one is never read.
        size = doc ? Buffer.byteLength(doc.getText()) : (await vscode.workspace.fs.stat(uri)).size;
      } catch {
        continue; // gone since the listing
      }
      candidates.push({
        path,
        size,
        ...(doc ? { languageId: doc.languageId } : {}),
        async read() {
          const text = doc
            ? doc.getText()
            : decoder.decode(await vscode.workspace.fs.readFile(uri));
          next.set(path, uri);
          if (doc) nextOpen.add(path);
          return text;
        },
      });
    }
    const r = await collectFiles(
      candidates,
      {},
      { signal, listingCapped: found.length > LISTING_CAP },
    );
    // A superseded or cancelled run must not replace the map a newer run built.
    if (!signal.aborted) {
      uris = next;
      openPaths = nextOpen;
    }
    return r;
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

  const controller = new SearchController(
    async (text, signal) => {
      // The collection is this search's output: start empty so nothing stale outlives its search.
      problems.clear();
      shown.clear();
      unrouted.clear();
      const q = parseQueryText(text);
      if (!q.ok) return q;
      const routing = await deps.routing();
      if (routing) {
        const { files, omitted } = await readFiles(signal);
        const sources = await deps.languages.sourcesResolver();
        if (!sources) return noProject();
        const r = await searchWorkspaceRouted(
          {
            ...routing,
            sources: (file) =>
              sources({ path: uris.get(file.path)?.fsPath ?? file.path, text: file.text }),
          },
          q.value,
          files,
          {
            signal,
            code,
            omitted,
            onDiagnostics: showProblems,
            onUnrouted: (path, n) => unrouted.set(path, n),
          },
        );
        showUnrouted();
        if (!r.ok) return r;
        return {
          ok: true,
          value: { ...r.value, problemFiles: r.value.problemFiles.filter((p) => !shown.has(p)) },
        };
      }
      const search = await deps.ensureSearch();
      if (!search.ok) return search;
      const { files, omitted } = await readFiles(signal);
      const vernacular = deps.session.index
        ?.ws()
        .filter((w) => w.kind === "vern")
        .map((w) => w.id);
      // Config is read once per run, per workspace folder; sources are then looked up per file.
      const sources = await deps.languages.sourcesResolver();
      const r = await searchWorkspace(search.value, q.value, files, {
        signal,
        code,
        onDiagnostics: showProblems,
        omitted,
        ...(vernacular?.length && sources
          ? {
              vernacular: {
                tags: vernacular,
                sources: (file) =>
                  sources({ path: uris.get(file.path)?.fsPath ?? file.path, text: file.text }),
              },
            }
          : {}),
      });
      if (!r.ok) return r;
      return {
        ok: true,
        value: { ...r.value, problemFiles: r.value.problemFiles.filter((p) => !shown.has(p)) },
      };
    },
    () => void panel?.webview.postMessage({ type: "vern.changed" }),
  );
  const syncProject = () => {
    const p = deps.session.project;
    const name = p ? basename(p.sourcePath, ".fwdata") : undefined;
    if (name !== controller.state.project) controller.setProject(name);
  };

  async function open(occurrence: Occurrence): Promise<void> {
    const uri = uris.get(occurrence.path);
    if (!uri) return;
    const range = new vscode.Range(
      occurrence.line,
      occurrence.column,
      occurrence.line,
      occurrence.column + (occurrence.end - occurrence.start),
    );
    await vscode.window.showTextDocument(uri, {
      selection: range,
      viewColumn: vscode.ViewColumn.One,
    });
  }

  function openPanel(): void {
    if (panel) {
      panel.reveal(vscode.ViewColumn.Beside, true);
      return;
    }
    const dist = vscode.Uri.joinPath(context.extensionUri, "dist", "search");
    const p = vscode.window.createWebviewPanel(
      "vern.search",
      "Vern: Morpheme Search",
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [dist], retainContextWhenHidden: true },
    );
    const handlers: Handlers = {
      "search.current": () => {
        deps.rpcCalls.push("search.current");
        syncProject();
        return controller.state;
      },
      "search.run": ({ query }) => {
        deps.rpcCalls.push("search.run");
        void runWithProgress(query);
        return null;
      },
      "search.cancel": () => {
        deps.rpcCalls.push("search.cancel");
        controller.cancel();
        return null;
      },
      "occurrence.open": async ({ occurrence }) => {
        deps.rpcCalls.push("occurrence.open");
        await open(occurrence);
        return null;
      },
    };
    const serve = createRpcServer(handlers, (m) => void p.webview.postMessage(m));
    p.webview.onDidReceiveMessage(serve, undefined, context.subscriptions);
    p.onDidDispose(() => (panel = undefined), undefined, context.subscriptions);
    p.webview.html = webviewHtml({
      nonce: randomBytes(16).toString("base64"),
      cspSource: p.webview.cspSource,
      scriptUri: p.webview.asWebviewUri(vscode.Uri.joinPath(dist, "search.js")).toString(),
      styleUri: p.webview.asWebviewUri(vscode.Uri.joinPath(dist, "search.css")).toString(),
    });
    panel = p;
  }

  /** The notification's Cancel and the page's Cancel stop the same run. */
  function runWithProgress(query: string): Thenable<void> {
    void context.workspaceState.update(LAST_QUERY, query);
    syncProject();
    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Vern: searching morphemes",
        cancellable: true,
      },
      async (_progress, token) => {
        const sub = token.onCancellationRequested(() => controller.cancel());
        try {
          await controller.start(query);
        } finally {
          sub.dispose();
        }
      },
    );
  }

  context.subscriptions.push(
    problems,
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
    vscode.commands.registerCommand(COMMAND, async (arg?: { query?: string }) => {
      const query =
        arg?.query ??
        (await vscode.window.showInputBox({
          title: "Vern: Search Morphemes",
          prompt:
            "Items: a gloss (AV), root.class:Category, entry:ID or msa:ID. Separate several with | (any of them). Or paste a JSON query.",
          value: context.workspaceState.get<string>(LAST_QUERY, ""),
          ignoreFocusOut: true,
        }));
      if (query === undefined || query.trim() === "") return undefined;
      openPanel();
      await runWithProgress(query);
      return controller.state;
    }),
  );
  return { state: () => controller.state };
}
