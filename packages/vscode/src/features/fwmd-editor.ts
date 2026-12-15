// The live-preview editor for `*.fw.md` (epic #237): a CustomTextEditorProvider hosting CodeMirror 6 in a
// webview. The TextDocument stays the source of truth: the webview edits a replica, and its changes come back here as
// WorkspaceEdits, so undo, dirty state, save, git and the other views keep working. The sync logic is the vscode-free
// `SyncSession` of @vern/fwmd-live (tested without vscode); this file is the vscode wiring.
import { randomBytes } from "node:crypto";
import type { Project } from "@vern/fwmd";
import {
  type HostToWeb,
  type LiveConfig,
  type Request,
  type Response,
  SyncSession,
  type WebToHost,
} from "@vern/fwmd-live/host";
import type { GuideQueryResult } from "@vern/ui/host";
import * as vscode from "vscode";
import { webviewHtml } from "../html.ts";
import { LIVE_GUIDE_VIEW_TYPE } from "../shown-documents.ts";
import { pageRoot } from "../webview-panel.ts";

export interface FwmdEditorDeps {
  /** The open project's analysis and vernacular writing systems, when a project is open. */
  project(): Pick<Project, "analysis" | "vernacular" | "writingSystems"> | undefined;
  /** The Guide's own query runner (`GuideApi.queryResults`): the same run the preview and Problems share. */
  queryResults(
    doc: vscode.TextDocument,
  ): Promise<{ line: number; result: GuideQueryResult }[] | undefined>;
  /** Fires when results may have changed under an unchanged Guide; the page asks again. */
  onQueriesChanged: vscode.Event<void>;
}

const NO_PROJECT = {
  analysis: "en",
  vernacular: "qaa",
  writingSystems: {
    en: { lang: "en", dir: "ltr" as const, font: "" },
    qaa: { lang: "qaa", dir: "ltr" as const, font: "" },
  },
};

/** The live view's settings: the project's writing systems and `vern.vernacular.*`, as the text editor's painter reads them. */
function liveConfig(deps: FwmdEditorDeps, readOnly: boolean): LiveConfig {
  const p = deps.project() ?? NO_PROJECT;
  const c = vscode.workspace.getConfiguration("vern.vernacular");
  const underline = c.get<string>("underline");
  return {
    readOnly,
    analysis: p.analysis,
    vernacular: p.vernacular.split(/[,\s]+/)[0] ?? p.vernacular,
    writingSystems: p.writingSystems,
    marks: {
      color: c.get<string>("color") ?? "fern",
      bold: c.get<boolean>("bold") ?? false,
      italic: c.get<boolean>("italic") ?? false,
      underline: underline === "solid" || underline === "dotted" ? underline : "none",
      font: c.get<string>("font") ?? "off",
    },
  };
}

/** What the integration test can observe and drive. */
export interface FwmdEditorApi {
  /** Messages the host posted to the webview, newest last. */
  posted(): readonly HostToWeb[];
  /** Delivers a message as if the webview had sent it. */
  receive(uri: vscode.Uri, msg: WebToHost): Promise<void>;
  /** The webview's replica of the document, as the host believes it (`\n` line ends). */
  authorityText(uri: vscode.Uri): string | undefined;
  /** How many updates the host's authority for the document has had (a push is made against this). */
  authorityVersion(uri: vscode.Uri): number | undefined;
  /** How many pushes the workbench turned away because the document moved, and the host made again. */
  retries(): number;
  /** How many times the two sides could not be reconciled and the webview was reset. */
  resyncs(): number;
  /** Uncaught errors, rejected promises and blocked resources (CSP) the page reported, oldest first. */
  pageErrors(): readonly string[];
}

const lsp = (s: vscode.DiagnosticSeverity): 1 | 2 | 3 | 4 => (s + 1) as 1 | 2 | 3 | 4;
const wirePos = (p: vscode.Position) => ({ line: p.line, character: p.character });
const toPos = (p: { line: number; character: number }) => new vscode.Position(p.line, p.character);

const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

async function renderHover(content: unknown): Promise<string> {
  const value =
    typeof content === "string"
      ? content
      : content && typeof content === "object" && "value" in content
        ? String((content as { value: unknown }).value)
        : "";
  if (!value) return "";
  try {
    // The Markdown extension's own renderer: the same HTML the text editor's hover shows.
    const html = await vscode.commands.executeCommand<string>("markdown.api.render", value);
    if (typeof html === "string") return html;
  } catch {
    // fall through to plain text
  }
  return `<pre>${escapeHtml(value)}</pre>`;
}

export function register(context: vscode.ExtensionContext, deps: FwmdEditorDeps): FwmdEditorApi {
  const posted: HostToWeb[] = [];
  // One session per open live editor; a document can be open in several (each has its own page and authority, and
  // another editor's change reaches a session as any outside change does).
  const sessions = new Map<string, SyncSession[]>();
  const pageErrors: string[] = [];
  const log = vscode.window.createOutputChannel("Vern Live Guide", { log: true });
  context.subscriptions.push(log);
  let resyncs = 0;
  let retries = 0;
  let sessionCounter = 0;

  function sessionFor(document: vscode.TextDocument, webview: vscode.Webview): SyncSession {
    let actions: (vscode.CodeAction | vscode.Command)[] = [];
    let rejected = false;
    const writable = vscode.workspace.fs.isWritableFileSystem(document.uri.scheme) !== false;
    const answer = async (request: Request): Promise<Response> => {
      const uri = document.uri;
      switch (request.method) {
        case "hover": {
          const hovers =
            (await vscode.commands.executeCommand<vscode.Hover[]>(
              "vscode.executeHoverProvider",
              uri,
              toPos(request.position),
            )) ?? [];
          const html = (
            await Promise.all(hovers.flatMap((h) => h.contents).map((c) => renderHover(c)))
          ).filter((h) => h !== "");
          return { method: "hover", html };
        }
        case "codeActions": {
          const range = new vscode.Range(toPos(request.start), toPos(request.end));
          actions =
            (await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[]>(
              "vscode.executeCodeActionProvider",
              uri,
              range,
              undefined,
              20,
            )) ?? [];
          return {
            method: "codeActions",
            actions: actions.map((a, index) => ({ index, title: a.title })),
          };
        }
        case "queries": {
          const found = await deps.queryResults(document);
          return { method: "queries", current: found !== undefined, results: found ?? [] };
        }
        case "runAction": {
          const action = actions[request.index];
          if (!action) return { method: "runAction", done: false };
          // A CodeAction carries an edit and/or a command; a bare Command is the command itself.
          const isAction = "kind" in action || "edit" in action;
          const edit = isAction ? (action as vscode.CodeAction).edit : undefined;
          if (edit) await vscode.workspace.applyEdit(edit);
          const run = isAction ? (action as vscode.CodeAction).command : (action as vscode.Command);
          if (run?.command)
            await vscode.commands.executeCommand(run.command, ...(run.arguments ?? []));
          return { method: "runAction", done: true };
        }
      }
    };
    return new SyncSession({
      port: {
        getText: () => document.getText(),
        version: () => document.version,
        applyEdits: (edits) => {
          const edit = new vscode.WorkspaceEdit();
          for (const e of edits)
            edit.replace(document.uri, new vscode.Range(toPos(e.start), toPos(e.end)), e.text);
          return Promise.resolve(vscode.workspace.applyEdit(edit));
        },
      },
      post: (msg) => {
        posted.push(msg);
        if (posted.length > 500) posted.splice(0, 250);
        void webview.postMessage(msg);
      },
      config: () => liveConfig(deps, rejected || !writable),
      diagnostics: () =>
        vscode.languages.getDiagnostics(document.uri).map((d) => ({
          start: wirePos(d.range.start),
          end: wirePos(d.range.end),
          severity: lsp(d.severity),
          message: d.message,
          ...(d.source ? { source: d.source } : {}),
          ...(d.code !== undefined
            ? { code: String(typeof d.code === "object" ? d.code.value : d.code) }
            : {}),
        })),
      answer,
      nextSession: () => ++sessionCounter,
      onRejected: () => {
        // A read-only file (or one VS Code will not edit just now): block typing with a notice, not a reset on every key;
        // the next change that comes from elsewhere lifts it.
        rejected = true;
      },
      onExternalChange: () => {
        // Another editor just changed the document, so a refusal was only for a moment: let the page type again.
        const was = rejected;
        rejected = false;
        return was;
      },
      onResync: () => {
        resyncs++;
      },
      onRetry: () => {
        retries++;
      },
      report: (message) => {
        log.error(message);
        if (pageErrors.length < 200) pageErrors.push(message);
      },
    });
  }

  const provider: vscode.CustomTextEditorProvider = {
    resolveCustomTextEditor(document, panel) {
      const dist = pageRoot(context, { dir: "fwmd-editor" });
      panel.webview.options = { enableScripts: true, localResourceRoots: [dist] };
      const asset = (ext: string) =>
        panel.webview.asWebviewUri(vscode.Uri.joinPath(dist, `fwmd-editor.${ext}`)).toString();
      panel.webview.html = webviewHtml({
        nonce: randomBytes(16).toString("base64"),
        cspSource: panel.webview.cspSource,
        scriptUri: asset("js"),
        styleUri: asset("css"),
      });
      const session = sessionFor(document, panel.webview);
      const key = document.uri.toString();
      sessions.set(key, [...(sessions.get(key) ?? []), session]);
      const subs: vscode.Disposable[] = [
        panel.webview.onDidReceiveMessage((m: WebToHost) => void session.handle(m)),
        vscode.workspace.onDidChangeTextDocument((e) => {
          if (e.document !== document || e.contentChanges.length === 0) return;
          const changes = e.contentChanges.map((c) => ({
            start: wirePos(c.range.start),
            end: wirePos(c.range.end),
            text: c.text,
          }));
          session.onDocumentChange(changes);
        }),
        // Ctrl+S must save what was just typed: the page pushes its pause-delayed typing first.
        vscode.workspace.onWillSaveTextDocument((e) => {
          if (e.document === document) e.waitUntil(session.flush());
        }),
        deps.onQueriesChanged(() => void panel.webview.postMessage({ type: "queriesChanged" })),
        vscode.languages.onDidChangeDiagnostics((e) => {
          if (e.uris.some((u) => u.toString() === key)) session.sendDiagnostics();
        }),
        vscode.workspace.onDidChangeConfiguration((e) => {
          if (e.affectsConfiguration("vern")) session.sendConfig();
        }),
      ];
      panel.onDidDispose(() => {
        for (const s of subs) s.dispose();
        const rest = (sessions.get(key) ?? []).filter((x) => x !== session);
        if (rest.length > 0) sessions.set(key, rest);
        else sessions.delete(key);
      });
    },
  };

  // A Problems row or a Find-in-Files hit opens the file with a selection, and a custom editor cannot take one: VS Code
  // opens a text editor for it (#273, #268). The reveal belongs in the live editor the person is already in, so the
  // new text editor is closed and its selection goes to the live page. `vern.fwmd.openText` and a text editor already
  // open are left alone, as is a plain open with the caret at the start.
  const textAllowed = new Map<string, number>();
  let knownTexts = new Set<vscode.TextEditor>(vscode.window.visibleTextEditors);
  const liveTabOf = (key: string) =>
    vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .find(
        (t) =>
          t.input instanceof vscode.TabInputCustom &&
          t.input.viewType === LIVE_GUIDE_VIEW_TYPE &&
          t.input.uri.toString() === key,
      );
  async function redirectReveal(editor: vscode.TextEditor): Promise<void> {
    const key = editor.document.uri.toString();
    const session = sessions.get(key)?.at(-1);
    if (!session?.ready) return;
    if ((textAllowed.get(key) ?? 0) > Date.now()) return;
    if (
      vscode.window.visibleTextEditors.some((e) => e !== editor && e.document === editor.document)
    )
      return;
    // The selection arrives just after the editor does.
    await new Promise<void>((resolve) => {
      const sub = vscode.window.onDidChangeTextEditorSelection((e) => {
        if (e.textEditor === editor) done();
      });
      const timer = setTimeout(done, 150);
      function done() {
        clearTimeout(timer);
        sub.dispose();
        resolve();
      }
    });
    const at = editor.selection.active;
    if (editor.selection.isEmpty && at.line === 0 && at.character === 0) return;
    const live = liveTabOf(key);
    if (!live) return;
    const text = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .find((t) => t.input instanceof vscode.TabInputText && t.input.uri.toString() === key);
    if (text) await vscode.window.tabGroups.close(text);
    await vscode.commands.executeCommand(
      "vscode.openWith",
      editor.document.uri,
      LIVE_GUIDE_VIEW_TYPE,
      {
        viewColumn: live.group.viewColumn,
      },
    );
    session.reveal(wirePos(at));
  }

  context.subscriptions.push(
    vscode.window.onDidChangeVisibleTextEditors((editors) => {
      const fresh = editors.filter((e) => !knownTexts.has(e));
      knownTexts = new Set(editors);
      for (const e of fresh) void redirectReveal(e);
    }),
    vscode.window.registerCustomEditorProvider(LIVE_GUIDE_VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    }),
    vscode.commands.registerCommand("vern.fwmd.openLive", async (arg?: vscode.Uri) => {
      const uri = arg ?? vscode.window.activeTextEditor?.document.uri;
      if (!uri) return;
      await vscode.commands.executeCommand("vscode.openWith", uri, LIVE_GUIDE_VIEW_TYPE);
    }),
    vscode.commands.registerCommand("vern.fwmd.openText", async (arg?: vscode.Uri) => {
      const uri = arg ?? vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      const target =
        uri instanceof vscode.Uri ? uri : (uri as { uri?: vscode.Uri } | undefined)?.uri;
      if (!target) return;
      textAllowed.set(target.toString(), Date.now() + 5_000);
      await vscode.commands.executeCommand("vscode.openWith", target, "default");
    }),
  );

  return {
    posted: () => posted,
    receive: async (uri, msg) => {
      await sessions.get(uri.toString())?.at(-1)?.handle(msg);
    },
    authorityText: (uri) => sessions.get(uri.toString())?.at(-1)?.authority?.text,
    authorityVersion: (uri) => sessions.get(uri.toString())?.at(-1)?.authority?.version,
    retries: () => retries,
    resyncs: () => resyncs,
    pageErrors: () => pageErrors,
  };
}
