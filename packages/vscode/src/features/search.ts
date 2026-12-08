import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import {
  extractorForPath,
  type Occurrence,
  parseQueryText,
  type Result,
  SEARCHABLE_EXTENSIONS,
  type SourceFile,
  searchWorkspace,
  type WorkspaceDeps,
} from "@vern/engine";
import { type Api, createRpcServer, type Handlers, type SearchState } from "@vern/ui/host";
import * as vscode from "vscode";
import { webviewHtml } from "../html.ts";
import type { ProjectSession } from "../project-session.ts";
import { SearchController } from "../search-controller.ts";

export interface SearchDeps {
  /** The engine, screen and lexicon for the open project, or why there are none. */
  ensureSearch(): Promise<Result<WorkspaceDeps>>;
  session: ProjectSession;
  rpcCalls: (keyof Api)[];
}

export interface SearchFeature {
  state(): SearchState;
}

const COMMAND = "vern.searchMorphemes";
const MAX_FILES = 2000;
const MAX_FILE_BYTES = 2_000_000;
const EXCLUDE = "**/{node_modules,.git,dist,out,.vscode-test}/**";
const LAST_QUERY = "vern.search.lastQuery";

/** Morpheme search (#11): a command with a query input, and a results page with cancel. */
export function register(context: vscode.ExtensionContext, deps: SearchDeps): SearchFeature {
  let panel: vscode.WebviewPanel | undefined;
  /** The files of the last run, by the name the engine reported, so a click can open one. */
  let uris = new Map<string, vscode.Uri>();

  /**
   * The workspace's searchable files. An open document's text (unsaved edits included) stands in for
   * its disk copy; open documents the listing missed (beyond its limit) are added.
   */
  async function readFiles(signal: AbortSignal): Promise<SourceFile[]> {
    const glob = `**/*.{${SEARCHABLE_EXTENSIONS.join(",")}}`;
    const found = await vscode.workspace.findFiles(glob, EXCLUDE, MAX_FILES);
    const open = new Map<string, vscode.TextDocument>();
    for (const d of vscode.workspace.textDocuments) {
      if (d.uri.scheme === "file" && !d.isClosed && extractorForPath(d.fileName)) {
        open.set(d.uri.toString(), d);
      }
    }
    const listed = new Set(found.map((u) => u.toString()));
    const extra = [...open.values()]
      .filter((d) => !listed.has(d.uri.toString()) && vscode.workspace.getWorkspaceFolder(d.uri))
      .map((d) => d.uri);
    const files: SourceFile[] = [];
    const next = new Map<string, vscode.Uri>();
    const decoder = new TextDecoder("utf-8");
    for (const uri of [...found, ...extra]) {
      if (signal.aborted) break;
      try {
        const doc = open.get(uri.toString());
        let text: string;
        if (doc) text = doc.getText();
        else {
          const bytes = await vscode.workspace.fs.readFile(uri);
          if (bytes.byteLength > MAX_FILE_BYTES) continue;
          text = decoder.decode(bytes);
        }
        const path = vscode.workspace.asRelativePath(uri, true);
        next.set(path, uri);
        files.push({ path, text });
      } catch {
        // Gone or unreadable between the listing and the read: not a search failure.
      }
    }
    uris = next;
    return files;
  }

  const controller = new SearchController(
    async (text, signal) => {
      const q = parseQueryText(text);
      if (!q.ok) return q;
      const search = await deps.ensureSearch();
      if (!search.ok) return search;
      const files = await readFiles(signal);
      const vernacular = deps.session.index
        ?.ws()
        .filter((w) => w.kind === "vern")
        .map((w) => w.id);
      return searchWorkspace(search.value, q.value, files, {
        signal,
        ...(vernacular?.length ? { vernacular } : {}),
      });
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
