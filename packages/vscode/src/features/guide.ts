// The Grammar Guide in VS Code (issues #12, #13): a read-only tree and `vern-guide:` documents (L12), working copies
// in the workspace (O2, L14), and the `fwmd` editor: diagnostics, formatter and a live preview (O6).

import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { SEARCHABLE_EXTENSIONS } from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import {
  exportExamples,
  type Finding,
  GUIDE_EXTENSION,
  type GuideRead,
  glossBlocks,
  isGuideExport,
  type Project,
  parse,
  readGuide,
} from "@vern/fwmd";
import { CHECKING_NOTE } from "@vern/fwmd-live/host";
import type { GuidePreview, GuideQueryResult, GuideRunResult, Handlers } from "@vern/ui/host";
import * as vscode from "vscode";
import type { Doc, OpenDocuments, Read } from "../open-documents.ts";
import { openWebviewPanel } from "../webview-panel.ts";
import { type GuideCheckDeps, guideChecksReply, runGuideChecks } from "./guide-checks.ts";
import { formatGuide, GUIDE_PARSE as PARSE } from "./guide-format.ts";
import { capFindings, type GuideAnalysis } from "./guide-large.ts";
import { LargeGuideWorker } from "./guide-large-client.ts";
import { insertLink } from "./guide-link-command.ts";
import {
  type GuideOutline,
  guideOutline,
  type OutlineSymbol,
  type SymbolKind,
} from "./guide-outline.ts";
import { guideProblems, queryProblems } from "./guide-problems.ts";
import { GuideQueryRuns, guideQueriesReply, type QueryRunDeps } from "./guide-queries.ts";
import { guideReader, isLargeGuide } from "./guide-reader.ts";
import { guideReferences } from "./guide-references.ts";
import { type RunOutcome, readGuideLenses, runPlan, startEngines } from "./guide-run.ts";
import { type GuideNode, guideNodes, itemText, partText, projectOf, slug } from "./guide-source.ts";
import { mapLensLines } from "./guide-stale.ts";
import { adoptOutline, forgetQueryResults, type GuideState, noteEdit } from "./guide-state.ts";
import { blockAtLine, lineOfBlock } from "./guide-sync.ts";
import { registerWorkingCopyCommands } from "./guide-working-copy-commands.ts";
import type { ShownDocuments } from "./shown-documents.ts";

export interface GuideDeps {
  /** Which documents are shown: a working copy is checked while a tab shows it, in a text editor or the live editor. */
  shown: ShownDocuments;
  index(): ProjectIndex | undefined;
  /** One line to the Vern output channel. */
  log(line: string): void;
  /** The open documents, fed by the adapter (`open-documents-adapter.ts`); the Guide reads those of language `fwmd`. */
  docs: OpenDocuments<vscode.TextDocument>;
  /** The source `.fwdata` path of the open project (kept in the working copy sidecar, never written to). */
  projectPath(): string | undefined;
  /** The projects an example may be checked against (#95): the open one and the `vern.grammarProjects` already opened. */
  grammars(): Pick<GuideCheckDeps, "catalog" | "defaultProject" | "loadedEngine" | "indexOf">;
  /** What the live `motif-query` blocks run on (#14): the same already-loaded engines, and the workspace files a search reads. */
  queries(): QueryRunDeps;
  /**
   * Starts a project's engine on the person's say-so (the "Run checks" action; a Guide never starts one by itself).
   * True when it is ready; the host has already told the person why when it is not.
   */
  startEngine(project: string): Promise<boolean>;
  /** Fires when a project's engine becomes ready, so the preview can check what it could not. */
  onEngineReady: vscode.Event<void>;
  /** Fires after a project is picked or reloaded. */
  onProjectChanged: vscode.Event<void>;
}

/** What `vern.guide.run` did, for the caller and the integration test. */
export type GuideRunReport =
  | ({ state: "ran" } & RunOutcome)
  /** Nothing to run, no open project, or no project with the Guide's language; the person was told which. */
  | { state: "nothing" | "no-project" | "no-grammar" };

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
  /**
   * The live results of a working copy's `motif-query` blocks, each with the zero-based line its fence starts on: the
   * same run (and the same shared slot) the preview and the Problems panel use, so one search serves all three.
   * `undefined` when the document changed during the run; `[]` when it has no query block.
   */
  queryResults(
    doc: vscode.TextDocument,
  ): Promise<{ line: number; result: GuideQueryResult }[] | undefined>;
  /**
   * The number of each gloss fence of a working copy, with the zero-based line its fence starts on, from the one read
   * every feature shares. `undefined` when the document changed during the read.
   */
  glossLabels(doc: vscode.TextDocument): Promise<{ line: number; label: string }[] | undefined>;
  /** How many of the document's findings the cap on a large Guide left out of its diagnostics (0 for a small one). */
  omittedFindings(doc: vscode.TextDocument): number;
  /** The first read of this large Guide is still running, so its findings, outline and numbers are not there yet (#381). */
  checking(doc: vscode.TextDocument): boolean;
  /** Fires when a document starts or stops being `checking`. */
  readonly onCheckingChanged: vscode.Event<void>;
  /** The text of the status bar's "checking" item while it shows, undefined while it is hidden. */
  checkingStatus(): string | undefined;
  /** What the preview's "Run checks" button does (the `guide.run` call it makes). */
  pressRunChecks(): Promise<GuideRunResult>;
  /** Fires when query results may have changed under an unchanged Guide (the engine loaded, the project or the searched files changed). */
  readonly onQueriesChanged: vscode.Event<void>;
}

const SCHEME = "vern-guide";
/** Why Format Document leaves a Guide export alone (shown as a hint on its first line). */
const EXPORT_HINT =
  "A Guide export written by Motif: Vern reads and checks it, but Format Document leaves it alone. Start a working copy to edit a section.";
const FALLBACK_PROJECT: Project = {
  analysis: "en",
  vernacular: "qaa",
  writingSystems: {
    en: { lang: "en", dir: "ltr", font: "Charis SIL" },
    qaa: { lang: "qaa", dir: "ltr", font: "Charis SIL" },
  },
};

const SYMBOL_KINDS: Record<SymbolKind, vscode.SymbolKind> = {
  part: vscode.SymbolKind.Module,
  section: vscode.SymbolKind.Namespace,
  heading: vscode.SymbolKind.String,
  query: vscode.SymbolKind.Function,
};

const toSymbol = (s: OutlineSymbol): vscode.DocumentSymbol => {
  const out = new vscode.DocumentSymbol(
    s.name,
    s.detail,
    SYMBOL_KINDS[s.kind],
    new vscode.Range(s.line, 0, s.endLine, s.endCharacter),
    new vscode.Range(s.line, 0, s.line, s.lineLength),
  );
  out.children = s.children.map(toSymbol);
  return out;
};

const severity = (f: Finding) =>
  f.severity === "error"
    ? vscode.DiagnosticSeverity.Error
    : f.severity === "warning"
      ? vscode.DiagnosticSeverity.Warning
      : vscode.DiagnosticSeverity.Hint;

const toRange = (r: Finding["range"]) =>
  new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character);

const toDiagnostic = (f: Finding): vscode.Diagnostic => {
  const d = new vscode.Diagnostic(toRange(f.range), f.message, severity(f));
  d.code = f.id;
  d.source = "fwmd";
  return d;
};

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
  // One record per open Guide file, made at open and dropped at close (#454): the text, the version, one read per
  // version for every feature (the worker for a very large Guide is inside it), and the gate every publish passes.
  const largeWorker = new LargeGuideWorker(
    () => new Worker(join(context.extensionPath, "dist", "guide-worker.cjs")),
    (key, message) => {
      // The worker was started again and failed a second time: say so where the person looks.
      deps.log(`Vern: reading the large Guide ${key} failed twice: ${message}`);
      const rec = docs.get(key);
      if (!rec) return;
      const d = new vscode.Diagnostic(
        new vscode.Range(0, 0, 0, 0),
        `Vern could not read this large Guide (${message}). Outline, checks and numbers wait for your next edit; the output channel "Vern" has the details.`,
        vscode.DiagnosticSeverity.Warning,
      );
      d.source = "fwmd";
      d.code = "vern.guide-read-failed";
      diagnostics.set(rec.view.uri, [d]);
      stateOf(rec).omitted = 0;
    },
  );
  const docs = deps.docs;
  const guideReads = docs.reader<GuideAnalysis, GuideState>({
    ...guideReader<vscode.TextDocument>(largeWorker, project),
    // What a read found is carried through the edits made since it began, the way the outline on screen is.
    onRead: (rec, r) =>
      void adoptOutline(
        guideReads.state(rec),
        { outline: r.value.outline, version: r.version },
        rec.version,
      ),
  });
  type GuideDoc = Doc<vscode.TextDocument>;
  const stateOf = (rec: GuideDoc): GuideState => guideReads.state(rec);
  context.subscriptions.push({
    dispose: () => {
      largeWorker.dispose();
    },
  });
  const recordOf = (doc: vscode.TextDocument): GuideDoc | undefined => docs.of(doc);
  /** The read of a document's current version (undefined: the document moved on, closed, or the read was aborted). */
  const readOf = async (doc: vscode.TextDocument): Promise<Read<GuideAnalysis> | undefined> => {
    const rec = recordOf(doc);
    return rec && guideReads.read(rec);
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
      path: `/${slug(n.abbreviation || n.title)}${GUIDE_EXTENSION}`,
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

  // ---- diagnostics and formatter ----
  const diagnostics = vscode.languages.createDiagnosticCollection("fwmd");
  const publishDiagnostics = (rec: GuideDoc, analysis: GuideAnalysis) => {
    const { document, isExport } = analysis.read;
    // A very large Guide shows its most serious findings: tens of thousands of squiggles cost more than they tell.
    const shown = isLargeGuide(rec.lineCount) ? capFindings(document.findings) : document.findings;
    const found = shown.map(toDiagnostic);
    stateOf(rec).omitted = document.findings.length - shown.length;
    // Format Document does nothing on an export; say why where the user will look.
    if (isExport) {
      const d = new vscode.Diagnostic(
        new vscode.Range(0, 0, 0, 0),
        EXPORT_HINT,
        vscode.DiagnosticSeverity.Hint,
      );
      d.code = "vern.guide-export";
      d.source = "fwmd";
      found.unshift(d);
    }
    diagnostics.set(rec.view.uri, found);
  };
  // The first read of a large Guide takes seconds, and nothing says it is running (#381): until its findings arrive
  // (or the read fails, which has its own warning) the live page and the status bar say "Checking this large Guide...".
  // The state holds the version the wait is for, so a read replaced by a newer edit leaves the newer wait alone.
  const checkingChanged = new vscode.EventEmitter<void>();
  const checkingItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 46);
  checkingItem.name = "Vern large Guide read";
  checkingItem.text = `$(sync~spin) ${CHECKING_NOTE}`;
  checkingItem.tooltip =
    "Vern is reading this very large Guide in the background. Its checks, outline and numbers arrive when it finishes; you can keep typing.";
  context.subscriptions.push(checkingItem, checkingChanged);
  const isChecking = (doc: vscode.TextDocument) =>
    (() => {
      const rec = docs.of(doc);
      return rec !== undefined && stateOf(rec).checking !== undefined;
    })();
  const updateCheckingItem = () => {
    if (deps.shown.documents().some(isChecking)) checkingItem.show();
    else checkingItem.hide();
  };
  context.subscriptions.push(
    checkingChanged.event(updateCheckingItem),
    deps.shown.onDidChangeShown(updateCheckingItem),
  );
  const stopChecking = (rec: GuideDoc, version?: number) => {
    const waiting = stateOf(rec).checking;
    if (waiting === undefined || (version !== undefined && waiting !== version)) return;
    stateOf(rec).checking = undefined;
    checkingChanged.fire();
  };
  const refreshDiagnostics = (rec: GuideDoc) => {
    const version = rec.version;
    if (
      isLargeGuide(rec.lineCount) &&
      !guideReads.latest(rec) &&
      stateOf(rec).checking === undefined
    ) {
      stateOf(rec).checking = version;
      checkingChanged.fire();
    }
    void guideReads.read(rec).then((r) => {
      try {
        // The findings are positions in this version's text: a read made for an older one is not published.
        if (r?.version === version) rec.publish(version, () => publishDiagnostics(rec, r.value));
      } finally {
        stopChecking(rec, version);
      }
    });
  };

  // ---- Problems panel: the Guide checks' findings (#14) ----
  // Same checks and verdict cache as the preview; an engine that is not already loaded is never started.
  const problems = vscode.languages.createDiagnosticCollection("vern-guide-checks");
  const queryRuns = new GuideQueryRuns();
  const lensesChanged = new vscode.EventEmitter<void>();
  async function refreshProblems(rec: GuideDoc): Promise<void> {
    const doc = rec.view;
    // Working copies only: the vern-guide: views are read-only projections of the project.
    // A document VS Code keeps after its tab closed is not "open"; only shown working copies are checked.
    if (doc.uri.scheme !== "file" || !deps.shown.isShown(doc)) return;
    const version = rec.version;
    // An edit or a close aborts this version's signal: the checks' engine calls and the query search stop with it.
    const signal = rec.signal;
    const run = ++stateOf(rec).problemRuns;
    // One run per document: an engine that became ready or a tab that was shown starts a newer one over the same version.
    const current = () =>
      rec.isCurrent(version) && stateOf(rec).problemRuns === run && deps.shown.isShown(doc);
    const r = await guideReads.read(rec);
    if (r?.version !== version || !current()) return;
    const { document, text, sourceLine } = r.value.read;
    const hasExamples = glossBlocks(document).length > 0;
    const hasQueries = document.blocks.some((b) => b.kind === "fence" && b.fence === "motif-query");
    if (!hasExamples && !hasQueries) {
      problems.delete(doc.uri);
      return;
    }
    const [checks, queries] = await Promise.all([
      hasExamples
        ? runGuideChecks(document, { ...deps.grammars(), isCurrent: current, signal })
        : undefined,
      hasQueries ? queryRuns.run(rec.key, version, document, deps.queries(), signal) : undefined,
    ]);
    if (checks?.state === "cancelled" || !current()) return;
    stateOf(rec).queries = queries ? { version, results: queries } : undefined;
    lensesChanged.fire();
    const found = [
      ...(checks ? guideProblems(text, document, checks) : []),
      ...(queries ? queryProblems(text, document, queries) : []),
    ];
    problems.set(
      doc.uri,
      found.map((p) => {
        const d = new vscode.Diagnostic(
          new vscode.Range(
            sourceLine(p.range.start.line),
            p.range.start.character,
            sourceLine(p.range.end.line),
            p.range.end.character,
          ),
          p.message,
          p.severity === "warning"
            ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Information,
        );
        d.code = p.code;
        d.source = p.source;
        if (p.related)
          d.relatedInformation = p.related.map(
            (r) =>
              new vscode.DiagnosticRelatedInformation(
                new vscode.Location(
                  doc.uri,
                  new vscode.Range(
                    sourceLine(r.range.start.line),
                    r.range.start.character,
                    sourceLine(r.range.end.line),
                    r.range.end.character,
                  ),
                ),
                r.message,
              ),
          );
        return d;
      }),
    );
  }
  const refreshAllProblems = () => {
    const shown = new Set(deps.shown.documents());
    for (const rec of docs.all()) {
      if (shown.has(rec.view)) void refreshProblems(rec);
      else {
        // A hidden working copy's verdicts may be out of date now; it is checked again when shown.
        stateOf(rec).problemRuns++;
        problems.delete(rec.view.uri);
      }
    }
  };

  const formatter: vscode.DocumentFormattingEditProvider = {
    provideDocumentFormattingEdits(doc) {
      const text = doc.getText();
      // An export is what Motif wrote: writing it back in canonical form would rewrite a file nobody edits by hand.
      if (isGuideExport(text)) return [];
      // A document with errors is left for the user to fix.
      const out = formatGuide(text);
      if (out === undefined || out === text) return [];
      return [
        vscode.TextEdit.replace(
          new vscode.Range(doc.positionAt(0), doc.positionAt(text.length)),
          out,
        ),
      ];
    },
  };

  // ---- outline, folding and run lenses (#251, #250) ----
  // A Guide keeps its last outline and lenses, carried through the edits, until the next read arrives (#264).
  const outline = async (doc: vscode.TextDocument): Promise<GuideOutline> => {
    const rec = recordOf(doc);
    await readOf(doc);
    // The outline is taken when a read finishes (`onRead`), carried to the document's version: a read answered after the
    // next edit still brings it.
    return (rec && stateOf(rec).outline) ?? { symbols: [], folds: [] };
  };
  const symbols: vscode.DocumentSymbolProvider = {
    provideDocumentSymbols: async (doc) => (await outline(doc)).symbols.map(toSymbol),
  };
  const folding: vscode.FoldingRangeProvider = {
    provideFoldingRanges: async (doc) =>
      (await outline(doc)).folds.map(
        (f) =>
          new vscode.FoldingRange(
            f.start,
            f.end,
            f.region ? vscode.FoldingRangeKind.Region : undefined,
          ),
      ),
  };
  // Working copies only: a vern-guide: view is a read-only projection, nothing to run there.
  const lenses: vscode.CodeLensProvider = {
    onDidChangeCodeLenses: lensesChanged.event,
    async provideCodeLenses(doc) {
      const rec = recordOf(doc);
      if (!rec || doc.uri.scheme !== "file") return [];
      const known = stateOf(rec).queries;
      const r = await readOf(doc);
      const found = r
        ? readGuideLenses(r.value.read, known?.version === r.version ? known.results : [])
        : (stateOf(rec).lenses ?? []);
      if (r) stateOf(rec).lenses = found;
      return found.map(
        (l) =>
          new vscode.CodeLens(new vscode.Range(l.line, 0, l.line, 0), {
            title: l.title,
            tooltip: l.tooltip,
            command: "vern.guide.run",
            arguments: [doc.uri],
          }),
      );
    },
  };

  const guideDocument = (arg: unknown): vscode.TextDocument | undefined => {
    const uri =
      arg instanceof vscode.Uri
        ? arg
        : typeof arg === "string"
          ? vscode.Uri.parse(arg)
          : vscode.window.activeTextEditor?.document.uri;
    const doc =
      uri && vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    return doc?.languageId === "fwmd" && doc.uri.scheme === "file" ? doc : undefined;
  };

  /**
   * "Run checks": starts the engine of each project the Guide's examples and queries need, if it is not running, then
   * checks and queries again. The only thing in a Guide that starts an engine, and only when asked.
   */
  async function runGuide(arg?: unknown): Promise<GuideRunReport | undefined> {
    const doc = guideDocument(arg);
    if (!doc) {
      void vscode.window.showInformationMessage(
        `Vern: open a Guide working copy (*${GUIDE_EXTENSION}) first.`,
      );
      return undefined;
    }
    const { catalog, defaultProject } = deps.grammars();
    const rec = recordOf(doc);
    const r = await readOf(doc);
    if (!rec || !r) return undefined;
    const plan = runPlan(r.value.read.document, catalog, defaultProject);
    if (plan.state !== "ready") {
      void vscode.window.showInformationMessage(
        plan.state === "nothing"
          ? "Vern: this Guide has no example or query that Vern runs."
          : plan.state === "no-project"
            ? "Vern: open a FieldWorks project first (Vern: Pick FieldWorks Project)."
            : "Vern: no open project has this Guide's language.",
      );
      return { state: plan.state };
    }
    const outcome = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Window,
        title: "Vern: starting the engine for this Guide",
      },
      () => startEngines(plan.projects, (p) => deps.startEngine(p)),
    );
    // The engine's ready event refreshes too; this makes the result certain when the command returns.
    queryRuns.invalidate();
    await refreshProblems(rec);
    notify();
    return { state: "ran", ...outcome };
  }

  // ---- preview ----
  const notify = () => void panel?.webview.postMessage({ type: "guide.changed" });
  let sentBlock = -1;
  let scrollsPosted = 0;
  // A reveal the host did itself fires the visible-range event; it is not the reader scrolling.
  let quietUntil = 0;
  /** The first line of each block of the newest read of the document: what the preview was last given. */
  const linesOf = (doc: vscode.TextDocument): number[] =>
    (() => {
      const rec = recordOf(doc);
      return (rec && guideReads.latest(rec)?.value.startLines) ?? [];
    })();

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

  // What the preview's reads and searches stop with: its panel closing, or the document moving on (an edit, a close).
  let panelScope = new AbortController();
  const previewScope = (): AbortSignal => {
    const rec = previewDoc && docs.of(previewDoc);
    return rec ? rec.scope(panelScope.signal) : panelScope.signal;
  };
  const handlers: Handlers = {
    "guide.reveal": ({ block }) => {
      revealBlock(block);
      return null;
    },
    // The preview's "Run checks" button: the same action as the lens and the title button.
    "guide.run": async () => {
      const report = await runGuide(previewDoc?.uri.toString());
      return { state: report?.state ?? "nothing" };
    },
    // Read only: checks the revision the view rendered, and stops when the buffer moves on.
    "guide.checks": (req) =>
      guideChecksReply(
        req,
        lastPreview,
        () =>
          previewDoc ? { uri: previewDoc.uri.toString(), version: previewDoc.version } : undefined,
        { ...deps.grammars(), signal: previewScope() },
      ),
    // Read only: runs the queries of the revision the view rendered, over the already-loaded engines.
    "guide.queries": (req) =>
      guideQueriesReply(
        req,
        lastPreview,
        () =>
          previewDoc ? { uri: previewDoc.uri.toString(), version: previewDoc.version } : undefined,
        queryRuns,
        deps.queries(),
        previewScope(),
        previewDoc?.uri.toString() ?? "",
      ),
    "guide.current": async () => {
      const doc = previewDoc;
      if (!doc) return undefined;
      const r = await readOf(doc);
      if (!r || doc !== previewDoc) return undefined;
      const { document } = r.value.read;
      const refs = guideReferences(document, deps.index());
      lastPreview = {
        document,
        revision: r.version,
        name: doc.uri.path.split("/").pop() ?? "",
        uri: doc.uri.toString(),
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

  /** Writes the active Guide next to itself with its examples as Pandoc example lists (#333) and returns the new file's path. */
  async function exportExamplesCommand(): Promise<string | undefined> {
    const doc = vscode.window.activeTextEditor?.document;
    if (doc?.languageId !== "fwmd" || doc.uri.scheme !== "file") {
      void vscode.window.showInformationMessage(
        "Vern: open a Guide working copy (a file) to export its examples.",
      );
      return undefined;
    }
    const out = exportExamples(parse(doc.getText(), PARSE));
    const target = vscode.Uri.file(doc.uri.fsPath.replace(/(\.fw)?\.md$/i, "") + ".pandoc.md");
    await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(out));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(target), {
      preview: true,
      viewColumn: vscode.ViewColumn.Beside,
    });
    return target.fsPath;
  }

  function openPreview(): void {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.languageId === "fwmd") previewDoc = editor.document;
    if (!previewDoc) {
      void vscode.window.showInformationMessage(
        `Vern: open a Guide working copy (*${GUIDE_EXTENSION}) first.`,
      );
      return;
    }
    if (panel) {
      panel.reveal(vscode.ViewColumn.Beside, true);
      notify();
      return;
    }
    panelScope = new AbortController();
    panel = openWebviewPanel(context, {
      viewType: "vern.guidePreview",
      title: "Vern: Guide Preview",
      dir: "guide",
      script: "guide",
      handlers,
      onCall: (m) => rpcCalls.push(m),
      onDispose: () => {
        panelScope.abort();
        panel = undefined;
      },
    });
  }

  const corpusWatcher = vscode.workspace.createFileSystemWatcher(
    `**/*.{${SEARCHABLE_EXTENSIONS.join(",")}}`,
  );
  // What the queries search changed: drop their results now, and show the new ones once the burst (a checkout) settles.
  // Anything that shows query results (the live Guide editor) asks again when this fires: the engine loaded, the
  // project changed, or the files the queries search changed.
  const queriesChanged = new vscode.EventEmitter<void>();
  const workspaceChanged = () => {
    queryRuns.workspaceChanged();
    docs.defer("queries", () => {
      notify();
      refreshAllProblems();
      queriesChanged.fire();
    });
  };
  context.subscriptions.push(
    treeChanged,
    // Every open or settled Guide is checked again once it has been still (the one scheduler, #454).
    guideReads.onQuiet((rec) => {
      refreshDiagnostics(rec);
      void refreshProblems(rec);
      if (previewDoc?.uri.toString() === rec.key) notify();
    }),
    // One cleanup: the record goes with its state; what was published for the file goes with it.
    docs.onClose((rec) => {
      stopChecking(rec);
      diagnostics.delete(rec.view.uri);
      problems.delete(rec.view.uri);
      queryRuns.forget(rec.key);
    }),
    docChanged,
    diagnostics,
    problems,
    vscode.window.registerTreeDataProvider("vern.guide", tree),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      onDidChange: docChanged.event,
      provideTextDocumentContent: (uri) => textOf(uri.query) ?? "",
    }),
    vscode.languages.registerDocumentFormattingEditProvider("fwmd", formatter),
    lensesChanged,
    vscode.languages.registerDocumentSymbolProvider("fwmd", symbols, { label: "Vern Guide" }),
    vscode.languages.registerFoldingRangeProvider("fwmd", folding),
    vscode.languages.registerCodeLensProvider("fwmd", lenses),
    vscode.commands.registerCommand("vern.guide.run", runGuide),
    queriesChanged,
    deps.onEngineReady(() => {
      queryRuns.invalidate();
      notify();
      refreshAllProblems();
      queriesChanged.fire();
    }),
    deps.onProjectChanged(() => {
      // An export is read under the project's writing systems, and a hit count made under the old grammar must not
      // stay on a lens (#327).
      docs.invalidate();
      forgetQueryResults(docs, guideReads);
      queryRuns.invalidate();
      refreshAllProblems();
      notify();
      queriesChanged.fire();
      treeChanged.fire();
      for (const n of nodes()) docChanged.fire(uriFor(n));
    }),
    // The files a query searches: a file on disk, another document's unsaved text, or the language settings changed.
    // The Guide's own edits are not a change (its words would only chase themselves); its save is.
    corpusWatcher,
    corpusWatcher.onDidCreate(workspaceChanged),
    corpusWatcher.onDidChange(workspaceChanged),
    corpusWatcher.onDidDelete(workspaceChanged),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern") || e.affectsConfiguration("files")) workspaceChanged();
    }),
    // A change to a document that is not a Guide may change what the queries search.
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length > 0 && e.document.languageId !== "fwmd") workspaceChanged();
    }),
    // The outline and lenses on screen move with the edit until the next read arrives; the squiggles VS Code moves itself.
    docs.onChange((rec, changes) =>
      noteEdit(stateOf(rec), rec.version, changes, (l) => mapLensLines(l, changes)),
    ),
    deps.shown.onDidChangeShown(refreshAllProblems),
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
    ...registerWorkingCopyCommands({
      guide,
      nodes,
      project,
      projectPath: () => deps.projectPath(),
    }),
    vscode.commands.registerCommand("vern.guide.openPreview", openPreview),
    vscode.commands.registerCommand("vern.guide.insertLink", (arg?: { guid?: string }) =>
      insertLink({ index: deps.index, project }, arg),
    ),
    vscode.commands.registerCommand("vern.guide.exportExamples", () => exportExamplesCommand()),
    vscode.window.onDidChangeTextEditorVisibleRanges(onVisibleRanges),
  );

  return {
    rpcCalls,
    lastPreview: () => lastPreview,
    nodes,
    blockLines: () => (previewDoc ? linesOf(previewDoc) : []),
    reveal: revealBlock,
    scrollsPosted: () => scrollsPosted,
    onQueriesChanged: queriesChanged.event,
    pressRunChecks: async () => {
      rpcCalls.push("guide.run");
      return handlers["guide.run"]?.(undefined) ?? { state: "nothing" };
    },
    omittedFindings: (doc) => {
      const rec = docs.of(doc);
      return rec ? stateOf(rec).omitted : 0;
    },
    checking: isChecking,
    onCheckingChanged: checkingChanged.event,
    checkingStatus: () => (deps.shown.documents().some(isChecking) ? checkingItem.text : undefined),
    glossLabels: async (doc) => {
      const r = await readOf(doc);
      return r?.version === doc.version && !doc.isClosed ? r.value.labels : undefined;
    },
    queryResults: async (doc) => {
      const rec = recordOf(doc);
      const r = await readOf(doc);
      if (!rec || r?.version !== doc.version) return undefined;
      const { document } = r.value.read;
      const isQuery = (b: GuideRead["document"]["blocks"][number]) =>
        b.kind === "fence" && b.fence === "motif-query";
      if (!document.blocks.some(isQuery)) return [];
      const results = await queryRuns.run(rec.key, r.version, document, deps.queries(), rec.signal);
      if (!results || !rec.isCurrent(r.version)) return undefined;
      return results.flatMap((result) =>
        document.blocks[result.block]?.range
          ? [{ line: r.value.startLines[result.block] ?? 0, result }]
          : [],
      );
    },
  };
}
