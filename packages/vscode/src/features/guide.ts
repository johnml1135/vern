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
import { clearOnProjectChange, GuideQueryMemo } from "../guide-query-memo.ts";
import { openWebviewPanel } from "../webview-panel.ts";
import { type GuideCheckDeps, guideChecksReply, runGuideChecks } from "./guide-checks.ts";
import { formatGuide, GUIDE_PARSE as PARSE } from "./guide-format.ts";
import { type GlossLabel, glossLabelLines } from "./guide-labels.ts";
import {
  capFindings,
  fromPlainRead,
  LARGE_GUIDE_LINES,
  LARGE_READ_MAX_WAIT_MS,
  LARGE_READ_QUIET_MS,
  type LargeGuideAnalysis,
} from "./guide-large.ts";
import { LargeGuideReader } from "./guide-large-client.ts";
import { insertLink } from "./guide-link-command.ts";
import {
  type GuideOutline,
  guideOutline,
  type OutlineSymbol,
  type SymbolKind,
} from "./guide-outline.ts";
import { guideProblems, queryProblems } from "./guide-problems.ts";
import { publishAfterRead } from "./guide-publish.ts";
import { GuideQueryRuns, guideQueriesReply, type QueryRunDeps } from "./guide-queries.ts";
import { debounced, queryRefresher, refreshTimings } from "./guide-query-refresh.ts";
import { guideReferences } from "./guide-references.ts";
import {
  type GuideLens,
  type RunOutcome,
  readGuideLenses,
  runPlan,
  startEngines,
} from "./guide-run.ts";
import { type GuideNode, guideNodes, itemText, partText, projectOf, slug } from "./guide-source.ts";
import { mapLensLines, mapOutline } from "./guide-stale.ts";
import { blockAtLine, blockStartLines, lineOfBlock, readStartLines } from "./guide-sync.ts";
import { VersionCache } from "./guide-version-cache.ts";
import { registerWorkingCopyCommands } from "./guide-working-copy-commands.ts";
import type { ShownDocuments } from "./shown-documents.ts";

export interface GuideDeps {
  /** Which documents are shown: a working copy is checked while a tab shows it, in a text editor or the live editor. */
  shown: ShownDocuments;
  index(): ProjectIndex | undefined;
  /** One line to the Vern output channel. */
  log(line: string): void;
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
  /** How many whole-Guide reads the worker started, cancelled (document changed), and how many stale results the host decoded anyway. For tests (#433). */
  largeReads(): { started: number; cancelled: number; forced: number; staleDecoded: number };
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
  /**
   * The one way the editor and the preview read a Guide file: an ordinary document, or a whole-Guide export read
   * under the open project's writing systems (#244).
   */
  const read = (text: string): GuideRead => readGuide(text, { ...PARSE, exportProject: project() });
  // One parse and one outline per document version, shared by the diagnostics, the Problems panel, the lenses, the
  // outline and the preview (#264). Dropped when the project changes (an export is read under its writing systems).
  const reads = new VersionCache<GuideRead>();
  const outlines = new VersionCache<ReturnType<typeof guideOutline>>();
  const readDoc = (doc: vscode.TextDocument): GuideRead =>
    reads.get(doc.uri.toString(), doc.version, () => read(doc.getText()));
  // A very large Guide is read in a worker thread, never on the host: one read per document version, shared by every
  // feature, copied back as plain data (#264). Engine calls stay on the host, fed from that data.
  const isLarge = (doc: vscode.TextDocument) => doc.lineCount >= LARGE_GUIDE_LINES;
  const largeReader = new LargeGuideReader(
    () => new Worker(join(context.extensionPath, "dist", "guide-worker.cjs")),
    (key, message) => {
      // The worker was started again and failed a second time: say so where the person looks, once for this version.
      deps.log(`Vern: reading the large Guide ${key} failed twice: ${message}`);
      const uri = vscode.Uri.parse(key);
      const d = new vscode.Diagnostic(
        new vscode.Range(0, 0, 0, 0),
        `Vern could not read this large Guide (${message}). Outline, checks and numbers wait for your next edit; the output channel "Vern" has the details.`,
        vscode.DiagnosticSeverity.Warning,
      );
      d.source = "fwmd";
      d.code = "vern.guide-read-failed";
      diagnostics.set(uri, [d]);
      omittedFindings.delete(key);
    },
    // A large read starts only after the document has been still this long (#433).
    LARGE_READ_QUIET_MS,
    LARGE_READ_MAX_WAIT_MS,
  );
  context.subscriptions.push({ dispose: () => largeReader.dispose() });
  interface LargeResult {
    read: GuideRead;
    analysis: LargeGuideAnalysis;
  }
  const largeRuns = new VersionCache<Promise<LargeResult | undefined>>();
  const largeDone = new Map<string, { version: number; result: LargeResult }>();
  const largeOf = (doc: vscode.TextDocument): Promise<LargeResult | undefined> => {
    const key = doc.uri.toString();
    const version = doc.version;
    // The text is copied only when this version has no read yet: every feature that asks again gets the same promise.
    return largeRuns.get(key, version, () => {
      const text = doc.getText();
      return largeReader.analyse(key, version, text, project()).then((analysis) => {
        if (!analysis) return undefined;
        const result = { read: fromPlainRead(analysis.read, text), analysis };
        largeDone.set(key, { version, result });
        return result;
      });
    });
  };
  /** The read of a document: at once for an ordinary Guide, from the worker for a very large one (undefined: replaced by a newer edit). */
  const readAsync = async (doc: vscode.TextDocument): Promise<GuideRead | undefined> =>
    isLarge(doc) ? (await largeOf(doc))?.read : readDoc(doc);
  const labelRuns = new VersionCache<GlossLabel[]>();
  /** The gloss numbers of a document, from the one read of its version (the worker's for a very large Guide). */
  const labelsOf = async (doc: vscode.TextDocument): Promise<GlossLabel[] | undefined> => {
    if (isLarge(doc)) return (await largeOf(doc))?.analysis.labels;
    const r = readDoc(doc);
    return labelRuns.get(doc.uri.toString(), doc.version, () =>
      glossLabelLines(r.document, r.text, r.sourceLine),
    );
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
  /** How many of a document's findings the cap left out of its diagnostics, for the live editor's count. */
  const omittedFindings = new Map<string, number>();
  const publishDiagnostics = (doc: vscode.TextDocument, read: GuideRead) => {
    const { document, isExport } = read;
    // A very large Guide shows its most serious findings: tens of thousands of squiggles cost more than they tell.
    const shown = isLarge(doc) ? capFindings(document.findings) : document.findings;
    const found = shown.map(toDiagnostic);
    omittedFindings.set(doc.uri.toString(), document.findings.length - shown.length);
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
    diagnostics.set(doc.uri, found);
  };
  // The first read of a large Guide takes seconds, and nothing says it is running (#381): until its findings arrive
  // (or the read fails, which has its own warning) the live page and the status bar say "Checking this large Guide...".
  // The value is the document version the wait is for, so a read replaced by a newer edit leaves the newer wait alone.
  const checkingFirst = new Map<string, number>();
  const checkingChanged = new vscode.EventEmitter<void>();
  const checkingItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 46);
  checkingItem.name = "Vern large Guide read";
  checkingItem.text = `$(sync~spin) ${CHECKING_NOTE}`;
  checkingItem.tooltip =
    "Vern is reading this very large Guide in the background. Its checks, outline and numbers arrive when it finishes; you can keep typing.";
  context.subscriptions.push(checkingItem, checkingChanged);
  const updateCheckingItem = () => {
    if (deps.shown.documents().some((d) => checkingFirst.has(d.uri.toString())))
      checkingItem.show();
    else checkingItem.hide();
  };
  context.subscriptions.push(
    checkingChanged.event(updateCheckingItem),
    deps.shown.onDidChangeShown(updateCheckingItem),
  );
  const stopChecking = (key: string, version?: number) => {
    if (!checkingFirst.has(key) || (version !== undefined && checkingFirst.get(key) !== version))
      return;
    checkingFirst.delete(key);
    checkingChanged.fire();
  };
  const refreshDiagnostics = (doc: vscode.TextDocument) => {
    // A re-check queued by an edit can run after the file closed; publishing then would leave findings for a closed file (#391).
    if (doc.languageId !== "fwmd" || doc.isClosed) return;
    if (!isLarge(doc)) return publishDiagnostics(doc, readDoc(doc));
    const key = doc.uri.toString();
    const version = doc.version;
    if (!largeDone.has(key)) {
      const was = checkingFirst.has(key);
      checkingFirst.set(key, version);
      if (!was) checkingChanged.fire();
    }
    // Published first, then cleared: the page never shows "no findings" between the two.
    void publishAfterRead(doc, readAsync(doc), (read) => publishDiagnostics(doc, read)).finally(
      () => stopChecking(key, version),
    );
  };

  // ---- Problems panel: the Guide checks' findings (#14) ----
  // Same checks and verdict cache as the preview; an engine that is not already loaded is never started.
  const problems = vscode.languages.createDiagnosticCollection("vern-guide-checks");
  const problemRuns = new Map<string, number>();
  const queryRuns = new GuideQueryRuns();
  // The last query results of a shown working copy, for the "Run query" lenses; only used for the same revision.
  const lastQueries = new GuideQueryMemo<readonly GuideQueryResult[]>();
  const lensesChanged = new vscode.EventEmitter<void>();
  async function refreshProblems(doc: vscode.TextDocument): Promise<void> {
    // Working copies only: the vern-guide: views are read-only projections of the project.
    // A document VS Code keeps after its tab closed is not "open"; only shown working copies are checked.
    if (doc.languageId !== "fwmd" || doc.uri.scheme !== "file") return;
    if (!deps.shown.isShown(doc)) return;
    const key = doc.uri.toString();
    const version = doc.version;
    const run = (problemRuns.get(key) ?? 0) + 1;
    problemRuns.set(key, run);
    const read = await readAsync(doc);
    if (!read || doc.isClosed || doc.version !== version || problemRuns.get(key) !== run) return;
    const { document, text, sourceLine } = read;
    const hasExamples = glossBlocks(document).length > 0;
    const hasQueries = document.blocks.some((b) => b.kind === "fence" && b.fence === "motif-query");
    if (!hasExamples && !hasQueries) {
      problems.delete(doc.uri);
      return;
    }
    const current = () => !doc.isClosed && doc.version === version && problemRuns.get(key) === run;
    const [checks, queries] = await Promise.all([
      hasExamples
        ? runGuideChecks(document, { ...deps.grammars(), isCurrent: current })
        : undefined,
      hasQueries ? queryRuns.run(key, version, document, deps.queries()) : undefined,
    ]);
    if (checks?.state === "cancelled" || !current()) return;
    if (queries) lastQueries.set(key, version, queries);
    else lastQueries.delete(key);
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
    // A hidden working copy's verdicts may be out of date now; it is checked again when shown.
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
  // A large Guide keeps its last outline and lenses, carried through the edits, until the next read arrives (#264).
  const lastOutline = new Map<string, GuideOutline>();
  const lastLenses = new Map<string, GuideLens[]>();
  const outline = async (doc: vscode.TextDocument): Promise<GuideOutline> => {
    if (!isLarge(doc))
      return outlines.get(doc.uri.toString(), doc.version, () => guideOutline(doc.getText()));
    const key = doc.uri.toString();
    const done = (await largeOf(doc))?.analysis.outline;
    if (done) lastOutline.set(key, done);
    return done ?? lastOutline.get(key) ?? { symbols: [], folds: [] };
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
      if (doc.uri.scheme !== "file") return [];
      const known = lastQueries.get(doc.uri.toString());
      const read = await readAsync(doc);
      const key = doc.uri.toString();
      const found = read
        ? readGuideLenses(read, known?.version === doc.version ? known.results : [])
        : (lastLenses.get(key) ?? []);
      if (read && isLarge(doc)) lastLenses.set(key, found);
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
    const read = await readAsync(doc);
    if (!read) return undefined;
    const plan = runPlan(read.document, catalog, defaultProject);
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
    await refreshProblems(doc);
    notify();
    return { state: "ran", ...outcome };
  }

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
    if (isLarge(doc)) {
      const done = largeDone.get(key);
      return done?.version === doc.version
        ? done.result.analysis.startLines
        : (starts?.lines ?? []);
    }
    if (starts?.uri !== key || starts.version !== doc.version) {
      const lines = readStartLines(readDoc(doc));
      starts = { uri: key, version: doc.version, lines };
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
        deps.grammars(),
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
        previewDoc?.uri.toString() ?? "",
      ),
    "guide.current": async () => {
      const doc = previewDoc;
      if (!doc) return undefined;
      const read = await readAsync(doc);
      if (!read || doc !== previewDoc) return undefined;
      const { document } = read;
      const refs = guideReferences(document, deps.index());
      lastPreview = {
        document,
        revision: doc.version,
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
    panel = openWebviewPanel(context, {
      viewType: "vern.guidePreview",
      title: "Vern: Guide Preview",
      dir: "guide",
      script: "guide",
      handlers,
      onCall: (m) => rpcCalls.push(m),
      onDispose: () => (panel = undefined),
    });
  }

  const corpusWatcher = vscode.workspace.createFileSystemWatcher(
    `**/*.{${SEARCHABLE_EXTENSIONS.join(",")}}`,
  );
  // What the queries search changed: drop their results now, and show the new ones once the burst (a checkout) settles.
  // Anything that shows query results (the live Guide editor) asks again when this fires: the engine loaded, the
  // project changed, or the files the queries search changed.
  const queriesChanged = new vscode.EventEmitter<void>();
  const queries = queryRefresher(queryRuns, () => {
    notify();
    refreshAllProblems();
    queriesChanged.fire();
  });
  const workspaceChanged = queries.workspaceChanged;
  const onChange = new Map<string, () => void>();
  context.subscriptions.push(
    treeChanged,
    queries,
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
    // A hit count made under the old grammar must not stay on a lens (#327).
    clearOnProjectChange(lastQueries, deps.onProjectChanged),
    deps.onProjectChanged(() => {
      queryRuns.invalidate();
      refreshAllProblems();
      notify();
      queriesChanged.fire();
      reads.clear();
      largeRuns.clear();
      labelRuns.clear();
      treeChanged.fire();
      for (const n of nodes()) docChanged.fire(uriFor(n));
    }),
    vscode.workspace.onDidOpenTextDocument((d) => {
      refreshDiagnostics(d);
      void refreshProblems(d);
    }),
    vscode.workspace.onDidCloseTextDocument((d) => {
      reads.forget(d.uri.toString());
      labelRuns.forget(d.uri.toString());
      largeRuns.forget(d.uri.toString());
      largeDone.delete(d.uri.toString());
      stopChecking(d.uri.toString());
      largeReader.forget(d.uri.toString());
      lastOutline.delete(d.uri.toString());
      omittedFindings.delete(d.uri.toString());
      lastLenses.delete(d.uri.toString());
      outlines.forget(d.uri.toString());
      diagnostics.delete(d.uri);
      problems.delete(d.uri);
      problemRuns.delete(d.uri.toString());
      lastQueries.delete(d.uri.toString());
      queryRuns.forget(d.uri.toString());
    }),
    // The files a query searches: a file on disk, another document's unsaved text, or the language settings changed.
    // The Guide's own edits are not a change (its words would only chase themselves); its save is.
    corpusWatcher,
    corpusWatcher.onDidCreate(workspaceChanged),
    corpusWatcher.onDidChange(workspaceChanged),
    corpusWatcher.onDidDelete(workspaceChanged),
    vscode.workspace.onDidChangeConfiguration(queries.configurationChanged),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.languageId !== "fwmd" && e.contentChanges.length > 0) workspaceChanged();
      const key = e.document.uri.toString();
      if (isLarge(e.document) && e.contentChanges.length > 0) {
        largeReader.touch(key);
        const changes = e.contentChanges.map((c) => ({
          start: c.range.start,
          end: c.range.end,
          text: c.text,
        }));
        const o = lastOutline.get(key);
        if (o) lastOutline.set(key, mapOutline(o, changes));
        const l = lastLenses.get(key);
        if (l) lastLenses.set(key, mapLensLines(l, changes));
      }
      // Findings of an older revision would point at the wrong text.
      if (e.document.languageId === "fwmd" && e.contentChanges.length > 0) {
        problemRuns.set(key, (problemRuns.get(key) ?? 0) + 1);
        problems.delete(e.document.uri);
      }
      // A very large Guide refreshes when typing pauses, never on a maximum wait (#264).
      const { delayMs, maxWaitMs } = refreshTimings(e.document.lineCount);
      const slot = `${key}|${maxWaitMs}`;
      let run = onChange.get(slot);
      if (!run) {
        run = debounced(
          () => {
            refreshDiagnostics(e.document);
            void refreshProblems(e.document);
            if (previewDoc?.uri.toString() === key) notify();
          },
          delayMs,
          maxWaitMs,
        );
        onChange.set(slot, run);
      }
      run();
    }),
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
  for (const d of vscode.workspace.textDocuments) refreshDiagnostics(d);
  refreshAllProblems();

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
    omittedFindings: (doc) => omittedFindings.get(doc.uri.toString()) ?? 0,
    checking: (doc) => checkingFirst.has(doc.uri.toString()),
    onCheckingChanged: checkingChanged.event,
    checkingStatus: () =>
      deps.shown.documents().some((d) => checkingFirst.has(d.uri.toString()))
        ? checkingItem.text
        : undefined,
    largeReads: () => ({
      started: largeReader.started,
      cancelled: largeReader.cancelled,
      forced: largeReader.forced,
      staleDecoded: largeReader.staleDecoded,
    }),
    glossLabels: async (doc) => {
      const version = doc.version;
      const labels = await labelsOf(doc);
      return labels && !doc.isClosed && doc.version === version ? labels : undefined;
    },
    queryResults: async (doc) => {
      const version = doc.version;
      // A large Guide's block start lines come with its worker read: the 5 MB text is not scanned on the host per reply (#433).
      const large = isLarge(doc) ? await largeOf(doc) : undefined;
      const read = large ? large.read : await readAsync(doc);
      if (!read) return undefined;
      const { document, text, sourceLine } = read;
      const isQuery = (b: GuideRead["document"]["blocks"][number]) =>
        b.kind === "fence" && b.fence === "motif-query";
      if (!document.blocks.some(isQuery)) return [];
      const results = await queryRuns.run(doc.uri.toString(), version, document, deps.queries());
      if (!results || doc.isClosed || doc.version !== version) return undefined;
      const starts = large ? undefined : blockStartLines(text, document.blocks);
      return results.flatMap((result) => {
        const range = document.blocks[result.block]?.range;
        if (!range) return [];
        // The block's offset is in the text that was parsed (an export is converted first); the editor wants its own line.
        if (large) return [{ line: large.analysis.startLines[result.block] ?? 0, result }];
        const line = starts?.[result.block] ?? 0;
        return [{ line: sourceLine(line), result }];
      });
    },
  };
}
