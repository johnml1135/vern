// The live-preview editor for `*.fw.md` (epic #237): a CustomTextEditorProvider hosting CodeMirror 6 in a
// webview. The TextDocument stays the source of truth: the webview edits a replica, and its changes come back here as
// WorkspaceEdits, so undo, dirty state, save, git and the other views keep working. The sync logic is the vscode-free
// `SyncSession` of @vern/fwmd-live (tested without vscode); this file is the vscode wiring.
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import type { WordAnalysis } from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import type { Project } from "@vern/fwmd";
import {
  type HostToWeb,
  type LiveConfig,
  pageWritingSystems,
  type Request,
  type Response,
  SyncSession,
  type WebToHost,
} from "@vern/fwmd-live/host";
import type { GuideQueryResult } from "@vern/ui/host";
import * as vscode from "vscode";
import { webviewHtml } from "../html.ts";
import { IMAGE_EXTENSIONS, pictureMarkup, pictureRef, resolvePicture } from "../picture-path.ts";
import { LIVE_GUIDE_VIEW_TYPE, pickCopy, replacesDirtyTextTab } from "../shown-documents.ts";
import { pageRoot } from "../webview-panel.ts";
import { linkItems, linkMarkupOf, morphemeSenses, wireAnalyses } from "./fwmd-pickers.ts";
import { StandardProblems } from "./fwmd-standard-problems.ts";
import { projectOf } from "./guide-source.ts";

export interface FwmdEditorDeps {
  /** The open project's analysis and vernacular writing systems, when a project is open. */
  project(): Pick<Project, "analysis" | "vernacular" | "writingSystems"> | undefined;
  /** The Guide's own query runner (`GuideApi.queryResults`): the same run the preview and Problems share. */
  queryResults(
    doc: vscode.TextDocument,
  ): Promise<{ line: number; result: GuideQueryResult }[] | undefined>;
  /** The read-only project index, for the link picker (#274); undefined when no project is open. */
  index(): ProjectIndex | undefined;
  /** The engine's full analyses of one word, or why there are none (no project, no engine, a failure). */
  analyze(
    word: string,
  ): Promise<{ ok: true; value: WordAnalysis } | { ok: false; message: string }>;
  /** The number of each gloss fence (`GuideApi.glossLabels`): the host's one read numbers the examples, the page does not parse. */
  glossLabels(doc: vscode.TextDocument): Promise<{ line: number; label: string }[] | undefined>;
  /** How many of the Guide's findings the host left out of the document's diagnostics (a large Guide shows 2,000). */
  omittedFindings(doc: vscode.TextDocument): number;
  /** The first read of this large Guide is still running (#381): the page says so. */
  checking(doc: vscode.TextDocument): boolean;
  /** Fires when a document starts or stops being `checking`. */
  onCheckingChanged: vscode.Event<void>;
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
    writingSystems: pageWritingSystems(p.writingSystems),
    marks: {
      color: c.get<string>("color") ?? "fern",
      bold: c.get<boolean>("bold") ?? false,
      italic: c.get<boolean>("italic") ?? false,
      underline: underline === "solid" || underline === "dotted" ? underline : "none",
      font: c.get<string>("font") ?? "off",
    },
  };
}

/** The folders the page may read pictures from: the document's folder and the workspace folders, and their real paths. */
function pictureFolders(document: vscode.TextDocument): vscode.Uri[] {
  const own = document.uri.scheme === "file" ? [vscode.Uri.joinPath(document.uri, "..")] : [];
  const all = [...own, ...(vscode.workspace.workspaceFolders ?? []).map((f) => f.uri)];
  const real = all.flatMap((u) => {
    if (u.scheme !== "file") return [];
    try {
      return [vscode.Uri.file(realpathSync(u.fsPath))];
    } catch {
      return [];
    }
  });
  return [...all, ...real];
}

/** The two dialogs Insert picture opens; a test replaces them (a native file dialog cannot be driven under xvfb). */
export interface PictureDialogs {
  /** The file the person picks, starting in the Guide's folder; undefined when they cancel. */
  pickFile(folder: vscode.Uri): Promise<vscode.Uri | undefined>;
  /** The alt text, starting with `initial`; undefined when they cancel. */
  askAlt(initial: string): Promise<string | undefined>;
}

const realDialogs: PictureDialogs = {
  pickFile: async (folder) =>
    (
      await vscode.window.showOpenDialog({
        defaultUri: folder,
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        openLabel: "Insert picture",
        title: "Insert picture",
        filters: { Pictures: [...IMAGE_EXTENSIONS] },
      })
    )?.[0],
  askAlt: (initial) =>
    Promise.resolve(
      vscode.window.showInputBox({
        title: "Insert picture",
        prompt: "Alt text: what the picture shows, for a reader who cannot see it",
        value: initial,
      }),
    ),
};

/** What the integration test can observe and drive. */
export interface FwmdEditorApi {
  /** The dialogs of Insert picture; the test sets these two members to answer without a window. */
  dialogs: PictureDialogs;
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
  /** The editor column of the live page the last reveal went to (the active or most recently focused copy). */
  lastRevealColumn(): vscode.ViewColumn | undefined;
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
  let lastRevealColumn: vscode.ViewColumn | undefined;
  const panels = new WeakMap<SyncSession, vscode.WebviewPanel>();
  const dialogs: PictureDialogs = { ...realDialogs };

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
        case "linkCandidates": {
          const ix = deps.index();
          return {
            method: "linkCandidates",
            items: ix ? linkItems(ix, projectOf(ix), request.query) : [],
          };
        }
        case "linkMarkup": {
          const ix = deps.index();
          const markup = ix
            ? linkMarkupOf(ix, projectOf(ix), request.guid, request.text)
            : undefined;
          return { method: "linkMarkup", ...(markup !== undefined ? { markup } : {}) };
        }
        case "morphemeSenses": {
          const ix = deps.index();
          if (!ix)
            return {
              method: "morphemeSenses",
              senses: [],
              note: "Open a FieldWorks project first.",
            };
          const senses = morphemeSenses(ix, projectOf(ix), request.form);
          return {
            method: "morphemeSenses",
            senses,
            ...(senses.length === 0
              ? { note: `No entry in the project has the form ${request.form}.` }
              : {}),
          };
        }
        case "wordAnalyses": {
          const ix = deps.index();
          if (!ix)
            return {
              method: "wordAnalyses",
              analyses: [],
              note: "Open a FieldWorks project first.",
            };
          const r = await deps.analyze(request.word);
          if (!r.ok) return { method: "wordAnalyses", analyses: [], note: r.message };
          const analyses = wireAnalyses(r.value, ix.ws(), ix);
          return {
            method: "wordAnalyses",
            analyses,
            ...(analyses.length === 0 ? { note: `${request.word} has no analysis to pick.` } : {}),
          };
        }
        case "labels": {
          const found = await deps.glossLabels(document);
          return { method: "labels", current: found !== undefined, labels: found ?? [] };
        }
        case "picture": {
          // The host decides what may be read: the real file must lie inside the Guide's workspace folder.
          if (uri.scheme !== "file")
            return { method: "picture", note: "Picture not shown: this file is not on disk." };
          const found = await resolvePicture(
            request.path,
            vscode.Uri.joinPath(uri, "..").fsPath,
            (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
          );
          return found.ok
            ? {
                method: "picture",
                uri: webview.asWebviewUri(vscode.Uri.file(found.file)).toString(),
              }
            : { method: "picture", note: found.note };
        }
        case "pictureMarkup": {
          if (uri.scheme !== "file")
            return {
              method: "pictureMarkup",
              note: "This file is not on disk, so a picture cannot be placed relative to it.",
            };
          const dir = vscode.Uri.joinPath(uri, "..");
          const file = await dialogs.pickFile(dir);
          if (!file) return { method: "pictureMarkup" };
          // Only a picture the Guide could draw is written: the real file is inside the workspace bound (as for `picture`).
          const ref = await pictureRef(
            file.fsPath,
            dir.fsPath,
            (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
          );
          if (!ref.ok) return { method: "pictureMarkup", note: ref.note };
          const alt = await dialogs.askAlt(ref.alt);
          if (alt === undefined) return { method: "pictureMarkup" };
          return { method: "pictureMarkup", markup: pictureMarkup(ref.path, alt) };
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
        lineCount: () => document.lineCount,
        lineText: (line) => document.lineAt(line).text,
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
      omittedGuideFindings: () => deps.omittedFindings(document),
      checking: () => deps.checking(document),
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

  // The standard's own checker (#319): a document shown in a live editor is checked on a worker thread.
  const standard = new StandardProblems(context.extensionPath);
  context.subscriptions.push(standard);

  const provider: vscode.CustomTextEditorProvider = {
    resolveCustomTextEditor(document, panel) {
      const dist = pageRoot(context, { dir: "fwmd-editor" });
      panel.webview.options = {
        enableScripts: true,
        localResourceRoots: [dist, ...pictureFolders(document)],
      };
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
      panels.set(session, panel);
      const subs: vscode.Disposable[] = [
        standard.watch(document),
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
        // The copy last focused is last in the list: a reveal goes to it.
        panel.onDidChangeViewState((e) => {
          if (!e.webviewPanel.active) return;
          const list = sessions.get(key) ?? [];
          sessions.set(key, [...list.filter((x) => x !== session), session]);
        }),
        deps.onQueriesChanged(() => void panel.webview.postMessage({ type: "queriesChanged" })),
        deps.onCheckingChanged(() => session.sendDiagnostics()),
        vscode.languages.onDidChangeDiagnostics((e) => {
          if (e.uris.some((u) => u.toString() === key)) session.sendDiagnostics();
        }),
        vscode.workspace.onDidChangeConfiguration((e) => {
          if (e.affectsConfiguration("vern")) session.sendConfig();
        }),
      ];
      panel.onDidDispose(() => {
        session.dispose();
        for (const s of subs) s.dispose();
        const rest = (sessions.get(key) ?? []).filter((x) => x !== session);
        if (rest.length > 0) sessions.set(key, rest);
        else sessions.delete(key);
      });
    },
  };

  // A Problems row opens the file with the diagnostic's range selected, and a custom editor cannot take a selection:
  // VS Code opens a text editor for it (#273, #268). Only that case is redirected: the new text editor's selection is
  // exactly the range of one of the document's diagnostics, so the reveal goes to the live editor the person is in
  // and the new text editor is closed. A text editor opened on purpose (Open With, Reopen Closed Editor, the
  // `vern.fwmd.openText` command) has no such selection and stays.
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
  const clickedDiagnostic = (editor: vscode.TextEditor) =>
    !editor.selection.isEmpty &&
    vscode.languages
      .getDiagnostics(editor.document.uri)
      .some((d) => d.range.isEqual(editor.selection));
  /** Resolves when the editor's selection is known: now, on its first change, or never if the editor goes away. */
  const selectionKnown = (editor: vscode.TextEditor) =>
    new Promise<boolean>((resolve) => {
      if (clickedDiagnostic(editor)) return resolve(true);
      const subs: vscode.Disposable[] = [];
      const done = (v: boolean) => {
        for (const d of subs) d.dispose();
        resolve(v);
      };
      // Only the selection the open itself makes counts: the first change, within a second. A later click or
      // double-click in a text editor opened on purpose must not be taken for a Problems click.
      const timer = setTimeout(() => done(false), 1_000);
      subs.push(
        { dispose: () => clearTimeout(timer) },
        vscode.window.onDidChangeTextEditorSelection((e) => {
          if (e.textEditor === editor) done(clickedDiagnostic(editor));
        }),
        vscode.window.onDidChangeVisibleTextEditors((eds) => {
          if (!eds.includes(editor)) done(false);
        }),
      );
    });
  async function redirectReveal(editor: vscode.TextEditor): Promise<void> {
    const key = editor.document.uri.toString();
    const copies = sessions.get(key) ?? [];
    // The click opened its text editor in the active group: the copy there takes the reveal, else the one last focused.
    const session = pickCopy(copies, (c) => panels.get(c)?.viewColumn, editor.viewColumn);
    if (!session?.ready) return;
    if ((textAllowed.get(key) ?? 0) > Date.now()) return;
    if (!(await selectionKnown(editor))) return;
    if ((textAllowed.get(key) ?? 0) > Date.now()) return;
    const live = liveTabOf(key);
    if (!live) return;
    const at = editor.selection.active;
    const text = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .find((t) => t.input instanceof vscode.TabInputText && t.input.uri.toString() === key);
    const openLive = (column: vscode.ViewColumn | undefined) =>
      vscode.commands.executeCommand("vscode.openWith", editor.document.uri, LIVE_GUIDE_VIEW_TYPE, {
        viewColumn: column,
      });
    const liveColumn = panels.get(session)?.viewColumn ?? live.group.viewColumn;
    let target = session;
    if (text && editor.document.isDirty) {
      // Closing the text tab of a document with unsaved typing asks "Save changes?" and "Don't Save" reverts the
      // document, which the live editor shares, so its typing is lost (#387, #399). Where the host supports it
      // (replacesDirtyTextTab), the live editor takes the text tab's place instead, with no prompt and no revert,
      // and a live tab already in that group is reused. Otherwise, or if that fails, the text tab stays open as a
      // background tab (#395); it is never closed here.
      let replaced = false;
      if (replacesDirtyTextTab(vscode.version)) {
        try {
          await vscode.window.showTextDocument(editor.document, {
            viewColumn: text.group.viewColumn,
            preserveFocus: false,
          });
          await vscode.commands.executeCommand("reopenActiveEditorWith", LIVE_GUIDE_VIEW_TYPE);
          replaced = true;
        } catch {
          replaced = false;
        }
      }
      if (replaced) {
        // The reveal goes to the copy in the text tab's group, which the replace may have just made.
        target = (await liveCopyIn(key, text.group.viewColumn)) ?? session;
      } else {
        await openLive(liveColumn);
      }
    } else {
      if (text) await vscode.window.tabGroups.close(text);
      await openLive(liveColumn);
    }
    lastRevealColumn = panels.get(target)?.viewColumn;
    target.reveal(wirePos(at));
  }
  /** The ready live copy of a Guide in a column, waiting a few seconds for one that was just opened. */
  async function liveCopyIn(
    key: string,
    column: vscode.ViewColumn,
  ): Promise<SyncSession | undefined> {
    const until = Date.now() + 5_000;
    while (Date.now() < until) {
      const found = (sessions.get(key) ?? []).find(
        (c) => c.ready && panels.get(c)?.viewColumn === column,
      );
      if (found) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    return undefined;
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
    // The pickers from the Command Palette, for a user who has not found the toolbar (#374): the live page the person
    // last used for the file in the active tab opens the picker.
    ...(["link", "morphemes", "gloss", "picture"] as const).map((picker) =>
      vscode.commands.registerCommand(`vern.fwmd.pick.${picker}`, async () => {
        const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        const uri = (input as { uri?: vscode.Uri } | undefined)?.uri;
        const session = uri ? sessions.get(uri.toString())?.at(-1) : undefined;
        const panel = session ? panels.get(session) : undefined;
        if (!panel) {
          void vscode.window.showInformationMessage(
            "Open a Guide in the live editor first (Vern: Open Guide in the live editor).",
          );
          return;
        }
        await panel.webview.postMessage({ type: "pick", picker } satisfies HostToWeb);
      }),
    ),
    vscode.commands.registerCommand("vern.fwmd.openText", async (arg?: vscode.Uri) => {
      const uri = arg ?? vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      const target =
        uri instanceof vscode.Uri ? uri : (uri as { uri?: vscode.Uri } | undefined)?.uri;
      if (!target) return;
      // VS Code reopens it with the caret it had, which can be a finding's range: this one is on purpose.
      textAllowed.set(target.toString(), Date.now() + 5_000);
      await vscode.commands.executeCommand("vscode.openWith", target, "default");
    }),
  );

  return {
    dialogs,
    posted: () => posted,
    receive: async (uri, msg) => {
      await sessions.get(uri.toString())?.at(-1)?.handle(msg);
    },
    authorityText: (uri) => sessions.get(uri.toString())?.at(-1)?.authority?.text,
    authorityVersion: (uri) => sessions.get(uri.toString())?.at(-1)?.authority?.version,
    lastRevealColumn: () => lastRevealColumn,
    retries: () => retries,
    resyncs: () => resyncs,
    pageErrors: () => pageErrors,
  };
}
