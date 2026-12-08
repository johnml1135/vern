// The Grammar Guide in VS Code (issues #12, #13): a read-only tree and `vern-guide:` documents (L12), drafting
// into the workspace (O2, L14), and the `fwmd` editor: diagnostics, formatter and a live preview (O6).
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { PanGlossEngine } from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import {
  canonicalize,
  type Finding,
  frameSkeleton,
  GDR_TABLE_STYLES,
  isGuideExport,
  type Project,
  parse,
  parseGuideExport,
  sectionSkeleton,
} from "@vern/fwmd";
import { createRpcServer, type GuidePreview, type Handlers } from "@vern/ui/host";
import * as vscode from "vscode";
import { webviewHtml } from "../html.ts";
import { guideChecksReply, runGuideChecks, VerdictCache } from "./guide-checks.ts";
import { type LinkCandidate, linkCandidates, linkMarkup } from "./guide-link.ts";
import { guideProblems } from "./guide-problems.ts";
import { guideReferences } from "./guide-references.ts";
import {
  type GuideNode,
  guideNodes,
  itemText,
  partOf,
  partText,
  projectOf,
  sectionInPartText,
  sha256,
  slug,
} from "./guide-source.ts";
import { blockAtLine, blockStartLines, lineOfBlock } from "./guide-sync.ts";

export interface GuideDeps {
  index(): ProjectIndex | undefined;
  /** The source `.fwdata` path of the open project (kept in the draft sidecar, never written to). */
  projectPath(): string | undefined;
  /** The open project's engine only when it is already loaded; never starts, downloads or prompts. */
  loadedEngine(): PanGlossEngine | undefined;
  /** Fires when the open project's engine becomes ready, so the preview can check what it could not. */
  onEngineReady: vscode.Event<void>;
  /** Identifies the loaded grammar (the cached copy's path). */
  grammarKey(): string | undefined;
  /** Fires after a project is picked or reloaded. */
  onProjectChanged: vscode.Event<void>;
}

/** What the integration test can observe. */
export interface GuideApi {
  /** RPC methods the preview webview has called, in order. */
  readonly rpcCalls: readonly string[];
  /** The last document the preview was given. */
  lastPreview(): GuidePreview | undefined;
  nodes(): GuideNode[];
  /** The first source line of each top-level block of the last preview (zero-based). */
  blockLines(): readonly number[];
  /** What `guide.reveal` does: scroll the editor to a block, returning its line (undefined if not visible). */
  reveal(block: number): number | undefined;
  /** How many `guide.scroll` messages the editor's scrolling has sent to the preview. */
  scrollsPosted(): number;
}

const SCHEME = "vern-guide";
const PARSE = { tableStyles: GDR_TABLE_STYLES };
const FALLBACK_PROJECT: Project = {
  analysis: "en",
  vernacular: "qaa",
  writingSystems: {
    en: { lang: "en", dir: "ltr", font: "Charis SIL" },
    qaa: { lang: "qaa", dir: "ltr", font: "Charis SIL" },
  },
};

const DEBOUNCE_MS = 150;

function debounced(fn: () => void): () => void {
  let t: NodeJS.Timeout | undefined;
  return () => {
    if (t) clearTimeout(t);
    t = setTimeout(fn, DEBOUNCE_MS);
  };
}

const severity = (f: Finding) =>
  f.severity === "error"
    ? vscode.DiagnosticSeverity.Error
    : f.severity === "warning"
      ? vscode.DiagnosticSeverity.Warning
      : vscode.DiagnosticSeverity.Hint;

const toRange = (r: Finding["range"]) =>
  new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character);

export function register(context: vscode.ExtensionContext, deps: GuideDeps): GuideApi {
  const rpcCalls: string[] = [];
  let lastPreview: GuidePreview | undefined;
  let panel: vscode.WebviewPanel | undefined;
  let previewDoc: vscode.TextDocument | undefined;

  const guide = () => deps.index()?.guide();
  const project = (): Project => {
    const ix = deps.index();
    return ix ? projectOf(ix) : FALLBACK_PROJECT;
  };
  const nodes = (): GuideNode[] => {
    const g = guide();
    return g ? guideNodes(g, project().analysis) : [];
  };

  // ---- tree and virtual documents ----
  const treeChanged = new vscode.EventEmitter<void>();
  const docChanged = new vscode.EventEmitter<vscode.Uri>();
  const label = (n: GuideNode) => (n.abbreviation ? `${n.abbreviation} ${n.title}` : n.title);

  const tree: vscode.TreeDataProvider<GuideNode> = {
    onDidChangeTreeData: treeChanged.event as vscode.Event<GuideNode | undefined>,
    getChildren: (n) => nodes().filter((x) => (n ? x.parentId === n.id : !x.parentId)),
    getTreeItem: (n) => {
      const hasChildren = nodes().some((x) => x.parentId === n.id);
      const item = new vscode.TreeItem(
        label(n),
        hasChildren
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.None,
      );
      item.id = n.id;
      item.contextValue = n.level === 1 ? "vernGuidePart" : "vernGuideSection";
      item.command = { command: "vern.guide.open", title: "Open", arguments: [{ id: n.id }] };
      return item;
    },
  };

  const uriFor = (n: GuideNode) =>
    vscode.Uri.from({
      scheme: SCHEME,
      path: `/${slug(n.abbreviation || n.title)}.fw.md`,
      query: n.id,
    });

  const textOf = (id: string): string | undefined => {
    const g = guide();
    const n = nodes().find((x) => x.id === id);
    if (!g || !n) return undefined;
    return n.level === 1 ? partText(g, id, project()) : itemText(g, id, project());
  };

  const idOf = (arg: unknown): string | undefined =>
    typeof arg === "object" && arg !== null && "id" in arg
      ? String((arg as { id: unknown }).id)
      : undefined;

  const draftFolder = (): string | undefined => {
    const configured =
      vscode.workspace.getConfiguration("vern").get<string>("guide.draftFolder") || "guide-drafts";
    if (isAbsolute(configured)) return configured;
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    return root ? join(root, configured) : undefined;
  };

  async function writeDraft(
    file: string,
    text: string,
    sidecar: Record<string, unknown>,
  ): Promise<string | undefined> {
    if (existsSync(file)) {
      void vscode.window.showWarningMessage(
        `Vern: ${file} already exists; opening it instead of overwriting.`,
      );
      return file;
    }
    await mkdir(join(file, ".."), { recursive: true });
    // The text is a draft in the workspace; nothing is written to FieldWorks (O2).
    await writeFile(file, text, "utf8");
    await writeFile(
      `${file}.json`,
      `${JSON.stringify({ ...sidecar, baseHash: sha256(text) }, null, 2)}\n`,
      "utf8",
    );
    return file;
  }

  async function startDraft(arg: unknown): Promise<string | undefined> {
    const g = guide();
    const id = idOf(arg);
    const n = nodes().find((x) => x.id === id);
    const dir = draftFolder();
    if (!g || !n) {
      void vscode.window.showWarningMessage(
        "Vern: pick a project with a Grammar Guide and a section first.",
      );
      return undefined;
    }
    if (!dir) {
      void vscode.window.showWarningMessage("Vern: open a folder to hold the draft.");
      return undefined;
    }
    const proj = project();
    const part = partOf(g, n.id);
    const partTitle = nodes().find((x) => x.id === part?.id)?.title ?? n.title;
    const text = n.level === 1 ? partText(g, n.id, proj) : sectionInPartText(g, n.id, proj);
    if (text === undefined) return undefined;
    const name =
      n.level === 1 ? slug(partTitle) : `${slug(partTitle)}-${slug(n.abbreviation || n.title)}`;
    const file = join(dir, `${name}.fw.md`);
    const covered = nodes().filter((x) => x.id === n.id || (n.level === 1 && x.parentId === n.id));
    const written = await writeDraft(file, text, {
      vern: 1,
      project: deps.projectPath(),
      from: "project",
      items: covered.map((x) => ({
        guid: x.id,
        id: x.abbreviation,
        baseHash: sha256(itemText(g, x.id, proj) ?? ""),
      })),
    });
    if (written) await vscode.window.showTextDocument(vscode.Uri.file(written));
    return written;
  }

  async function newDraft(arg?: {
    title?: string;
    kind?: "section" | "frame";
  }): Promise<string | undefined> {
    const dir = draftFolder();
    if (!dir) {
      void vscode.window.showWarningMessage("Vern: open a folder to hold the draft.");
      return undefined;
    }
    let kind = arg?.kind;
    if (!kind) {
      const pick = await vscode.window.showQuickPick(
        [
          { label: "Part with one section", draft: "section" as const },
          { label: "Frame (the names the grammar may use)", draft: "frame" as const },
        ],
        { placeHolder: "What do you want to draft?" },
      );
      kind = pick?.draft;
    }
    if (!kind) return undefined;
    let title = arg?.title;
    if (kind === "section" && title === undefined)
      title = await vscode.window.showInputBox({
        prompt: "Title of the new Guide part",
        value: "New part",
      });
    if (kind === "section" && !title) return undefined;
    const proj = project();
    const skeleton =
      kind === "frame" ? frameSkeleton() : sectionSkeleton(title as string, "New section");
    const text = canonicalize(`${skeleton}\n`, {
      ...PARSE,
      project: { ...proj, tableStyles: GDR_TABLE_STYLES },
      analysis: proj.analysis,
      vernacular: proj.vernacular,
    });
    const file = join(dir, `${kind === "frame" ? "frame" : slug(title as string)}.fw.md`);
    const written = await writeDraft(file, text, {
      vern: 1,
      project: deps.projectPath(),
      from: "template",
      items: [],
    });
    if (written) await vscode.window.showTextDocument(vscode.Uri.file(written));
    return written;
  }

  // ---- diagnostics and formatter ----
  const diagnostics = vscode.languages.createDiagnosticCollection("fwmd");
  const refreshDiagnostics = (doc: vscode.TextDocument) => {
    if (doc.languageId !== "fwmd") return;
    const found = parse(doc.getText(), PARSE).findings;
    diagnostics.set(
      doc.uri,
      found.map((f) => {
        const d = new vscode.Diagnostic(toRange(f.range), f.message, severity(f));
        d.code = f.id;
        d.source = "fwmd";
        return d;
      }),
    );
  };

  // ---- Problems panel: the Guide checks' findings (#14) ----
  // Same checks and verdict cache as the preview; an engine that is not already loaded is never started.
  const problems = vscode.languages.createDiagnosticCollection("vern-guide-checks");
  const problemRuns = new Map<string, number>();
  async function refreshProblems(doc: vscode.TextDocument): Promise<void> {
    // Drafts only: the vern-guide: views are read-only projections of the project.
    // A document VS Code keeps after its tab closed is not "open"; only shown drafts are checked.
    if (doc.languageId !== "fwmd" || doc.uri.scheme !== "file") return;
    if (!vscode.window.visibleTextEditors.some((e) => e.document === doc)) return;
    const key = doc.uri.toString();
    const version = doc.version;
    const run = (problemRuns.get(key) ?? 0) + 1;
    problemRuns.set(key, run);
    const text = doc.getText();
    const document = parse(text, PARSE);
    const hasExamples = document.blocks.some((b) => b.kind === "interlinear");
    if (!hasExamples) {
      problems.delete(doc.uri);
      return;
    }
    const current = () => !doc.isClosed && doc.version === version && problemRuns.get(key) === run;
    const checks = await runGuideChecks(document, {
      engine: deps.loadedEngine(),
      index: deps.index(),
      grammarKey: deps.grammarKey(),
      cache: verdicts,
      isCurrent: current,
    });
    if (checks.state === "cancelled" || !current()) return;
    problems.set(
      doc.uri,
      guideProblems(text, document, checks).map((p) => {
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
        d.code = p.code;
        d.source = p.source;
        return d;
      }),
    );
  }
  const refreshAllProblems = () => {
    const shown = new Set(vscode.window.visibleTextEditors.map((e) => e.document));
    // A hidden draft's verdicts may be out of date now; it is checked again when shown.
    for (const d of vscode.workspace.textDocuments)
      if (!shown.has(d)) {
        problemRuns.set(d.uri.toString(), (problemRuns.get(d.uri.toString()) ?? 0) + 1);
        problems.delete(d.uri);
      }
    for (const d of shown) void refreshProblems(d);
  };

  const formatter: vscode.DocumentFormattingEditProvider = {
    provideDocumentFormattingEdits(doc) {
      const text = doc.getText();
      // A document with errors would lose the markup the reader cannot keep; leave it for the user to fix.
      if (parse(text, PARSE).findings.some((f) => f.severity === "error")) return [];
      const out = canonicalize(text, PARSE);
      if (out === text) return [];
      return [
        vscode.TextEdit.replace(
          new vscode.Range(doc.positionAt(0), doc.positionAt(text.length)),
          out,
        ),
      ];
    },
  };

  // ---- preview ----
  const notify = () => void panel?.webview.postMessage({ type: "guide.changed" });
  // Scroll sync: the first line of each block of the previewed document, cached per document version.
  let starts: { uri: string; version: number; lines: number[] } | undefined;
  let sentBlock = -1;
  let scrollsPosted = 0;
  // A reveal the host did itself fires the visible-range event; it is not the reader scrolling.
  let quietUntil = 0;
  const linesOf = (doc: vscode.TextDocument): number[] => {
    const key = doc.uri.toString();
    if (starts?.uri !== key || starts.version !== doc.version) {
      const text = doc.getText();
      starts = {
        uri: key,
        version: doc.version,
        lines: blockStartLines(text, parse(text, PARSE).blocks),
      };
    }
    return starts.lines;
  };

  /** Scrolls the previewed editor to a block; the source line, or undefined when the editor is not visible. */
  function revealBlock(block: number): number | undefined {
    const doc = previewDoc;
    const editor = doc && vscode.window.visibleTextEditors.find((e) => e.document === doc);
    const line = doc && lineOfBlock(linesOf(doc), block);
    if (!editor || line === undefined) return undefined;
    quietUntil = Date.now() + 300;
    sentBlock = block;
    editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.AtTop);
    return line;
  }

  const verdicts = new VerdictCache();

  const handlers: Handlers = {
    "guide.reveal": ({ block }) => {
      rpcCalls.push("guide.reveal");
      revealBlock(block);
      return null;
    },
    // Read only: checks the revision the view rendered, and stops when the buffer moves on.
    "guide.checks": (req) =>
      guideChecksReply(
        req,
        lastPreview,
        () =>
          previewDoc ? { uri: previewDoc.uri.toString(), version: previewDoc.version } : undefined,
        {
          engine: () => deps.loadedEngine(),
          index: deps.index(),
          grammarKey: deps.grammarKey(),
          cache: verdicts,
        },
      ),
    "guide.current": () => {
      rpcCalls.push("guide.current");
      if (!previewDoc) return undefined;
      // A whole-Guide export (record files) is shown as one document; its Problems squiggles are not mapped back.
      const shown = previewDoc.getText();
      const document = isGuideExport(shown) ? parseGuideExport(shown, PARSE) : parse(shown, PARSE);
      const refs = guideReferences(document, deps.index());
      lastPreview = {
        document,
        revision: previewDoc.version,
        name: previewDoc.uri.path.split("/").pop() ?? "",
        uri: previewDoc.uri.toString(),
        ...(refs && { references: refs }),
      };
      return lastPreview;
    },
  };

  function onVisibleRanges(e: vscode.TextEditorVisibleRangesChangeEvent): void {
    if (!panel || e.textEditor.document !== previewDoc || Date.now() < quietUntil) return;
    const top = e.visibleRanges[0]?.start.line;
    if (top === undefined) return;
    const block = blockAtLine(linesOf(e.textEditor.document), top);
    if (block === sentBlock) return;
    sentBlock = block;
    scrollsPosted++;
    void panel.webview.postMessage({ type: "guide.scroll", block });
  }

  // ---- link picker ----
  const quickLabel = (c: LinkCandidate) => ({ label: c.name, description: c.description, c });

  // The list is searched as the user types and capped, so a large lexicon never fills the pick.
  function pickCandidate(ix: ProjectIndex, proj: Project): Promise<LinkCandidate | undefined> {
    const qp = vscode.window.createQuickPick<ReturnType<typeof quickLabel>>();
    qp.placeholder = "Link to a Guide section, text or lexicon entry (type to search)";
    const refresh = () => {
      qp.items = linkCandidates(ix, proj, qp.value).map((c) => ({
        ...quickLabel(c),
        // The list is already filtered; VS Code must not filter it again by its own rules.
        alwaysShow: true,
      }));
    };
    refresh();
    return new Promise((resolve) => {
      qp.onDidChangeValue(refresh);
      qp.onDidAccept(() => {
        resolve(qp.selectedItems[0]?.c);
        qp.hide();
      });
      qp.onDidHide(() => {
        resolve(undefined);
        qp.dispose();
      });
      qp.show();
    });
  }

  async function insertLink(arg?: { guid?: string }): Promise<string | undefined> {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.languageId !== "fwmd") {
      void vscode.window.showInformationMessage("Vern: open a Guide draft (*.fw.md) first.");
      return undefined;
    }
    const ix = deps.index();
    if (!ix) {
      void vscode.window.showWarningMessage("Vern: pick a FieldWorks project to link into first.");
      return undefined;
    }
    const proj = project();
    const chosen = arg?.guid
      ? linkCandidates(ix, proj, "", Number.POSITIVE_INFINITY).find((c) => c.guid === arg.guid)
      : await pickCandidate(ix, proj);
    if (!chosen) return undefined;
    const markup = linkMarkup(chosen, proj);
    await editor.edit((b) => {
      for (const s of editor.selections) b.replace(s, markup);
    });
    return markup;
  }

  function openPreview(): void {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.languageId === "fwmd") previewDoc = editor.document;
    if (!previewDoc) {
      void vscode.window.showInformationMessage("Vern: open a Guide draft (*.fw.md) first.");
      return;
    }
    if (panel) {
      panel.reveal(vscode.ViewColumn.Beside, true);
      notify();
      return;
    }
    const dist = vscode.Uri.joinPath(context.extensionUri, "dist", "guide");
    const p = vscode.window.createWebviewPanel(
      "vern.guidePreview",
      "Vern: Guide Preview",
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        localResourceRoots: [dist],
      },
    );
    panel = p;
    p.webview.html = webviewHtml({
      nonce: randomBytes(16).toString("base64"),
      cspSource: p.webview.cspSource,
      scriptUri: p.webview.asWebviewUri(vscode.Uri.joinPath(dist, "guide.js")).toString(),
      styleUri: p.webview.asWebviewUri(vscode.Uri.joinPath(dist, "guide.css")).toString(),
    });
    const serve = createRpcServer(handlers, (m) => void p.webview.postMessage(m));
    p.webview.onDidReceiveMessage(serve, undefined, context.subscriptions);
    p.onDidDispose(() => (panel = undefined), undefined, context.subscriptions);
  }

  const onChange = new Map<string, () => void>();
  context.subscriptions.push(
    treeChanged,
    docChanged,
    diagnostics,
    problems,
    vscode.window.registerTreeDataProvider("vern.guide", tree),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      onDidChange: docChanged.event,
      provideTextDocumentContent: (uri) => textOf(uri.query) ?? "",
    }),
    vscode.languages.registerDocumentFormattingEditProvider("fwmd", formatter),
    deps.onEngineReady(() => {
      notify();
      refreshAllProblems();
    }),
    deps.onProjectChanged(() => {
      verdicts.clear();
      refreshAllProblems();
      notify();
      treeChanged.fire();
      for (const n of nodes()) docChanged.fire(uriFor(n));
    }),
    vscode.workspace.onDidOpenTextDocument((d) => {
      refreshDiagnostics(d);
      void refreshProblems(d);
    }),
    vscode.workspace.onDidCloseTextDocument((d) => {
      diagnostics.delete(d.uri);
      problems.delete(d.uri);
      problemRuns.delete(d.uri.toString());
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      const key = e.document.uri.toString();
      // Findings of an older revision would point at the wrong text.
      if (e.document.languageId === "fwmd" && e.contentChanges.length > 0) {
        problemRuns.set(key, (problemRuns.get(key) ?? 0) + 1);
        problems.delete(e.document.uri);
      }
      let run = onChange.get(key);
      if (!run) {
        run = debounced(() => {
          refreshDiagnostics(e.document);
          void refreshProblems(e.document);
          if (previewDoc?.uri.toString() === key) notify();
        });
        onChange.set(key, run);
      }
      run();
    }),
    vscode.window.onDidChangeVisibleTextEditors(refreshAllProblems),
    vscode.window.onDidChangeActiveTextEditor((ed) => {
      if (ed?.document.languageId === "fwmd" && panel) {
        previewDoc = ed.document;
        sentBlock = -1;
        notify();
      }
    }),
    vscode.commands.registerCommand("vern.guide.open", async (arg: unknown) => {
      const n = nodes().find((x) => x.id === idOf(arg));
      if (!n) return undefined;
      const uri = uriFor(n);
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), {
        preview: true,
      });
      return uri.toString();
    }),
    vscode.commands.registerCommand("vern.guide.startDraft", startDraft),
    vscode.commands.registerCommand("vern.guide.newDraft", newDraft),
    vscode.commands.registerCommand("vern.guide.openPreview", openPreview),
    vscode.commands.registerCommand("vern.guide.insertLink", insertLink),
    vscode.window.onDidChangeTextEditorVisibleRanges(onVisibleRanges),
  );
  for (const d of vscode.workspace.textDocuments) refreshDiagnostics(d);
  refreshAllProblems();

  return {
    rpcCalls,
    lastPreview: () => lastPreview,
    nodes,
    blockLines: () => (previewDoc ? linesOf(previewDoc) : []),
    reveal: revealBlock,
    scrollsPosted: () => scrollsPosted,
  };
}
