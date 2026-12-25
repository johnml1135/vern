import { basename } from "node:path";
import {
  type CatalogProject,
  canLexiconEntry,
  entryFromEngine,
  entryFromLexiconItem,
  type LexiconDocument,
  type LexiconEntryCapable,
  type PanGlossEngine,
  type RoutedWord,
  routedWordInExtraction,
  routedWordsOfText,
  type SourceFile,
  type WordAnalysis,
  type WordRouting,
  wsInfoFromReady,
} from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import type { Entry, WsInfo } from "@vern/fieldworks/types";
import {
  type Api,
  type Handlers,
  type Headwords,
  headwordsOf,
  type PanelState,
  type SelectionState,
} from "@vern/ui/host";
import * as vscode from "vscode";
import { addedStemState } from "../added-stems.ts";
import { AnalysisController, caretOrigin, type Target } from "../analysis-controller.ts";
import { loadCodeExtractors } from "../code-extractors.ts";
import { hoverHtml, md } from "../hover-text.ts";
import type { LanguageHost } from "../language-host.ts";
import { LatestOnly } from "../latest-only.ts";
import type { OpenDocuments } from "../open-documents.ts";
import { prepareDocumentBlocks } from "../open-documents-adapter.ts";
import type { ProjectEvent } from "../project-registry.ts";
import type { ProjectSession } from "../project-session.ts";
import { isVernData } from "../scan-paths.ts";
import { withProjects } from "../selection-projects.ts";
import { openWebviewPanel } from "../webview-panel.ts";
import type { Editors, EditorView } from "./editors.ts";

/** What the feature needs from the extension. */
export interface AnalysisDeps {
  /** The engine loaded on a project's copy (the open project when none is named); may prompt the user to pick a project. */
  ensureEngine(project?: string): Promise<PanGlossEngine | undefined>;
  session: ProjectSession;
  /** Which editor is active and where its caret is. */
  editors: Editors;
  /** Language per span: what counts as vernacular is what search counts. */
  languages: LanguageHost;
  /** The same, for work the user did not ask for (hover, cursor follow): a failure is logged, never shown. */
  quietEngine(project?: string): Promise<PanGlossEngine | undefined>;
  /** The project's engine only when it is already ready (never spawns `serve`). */
  readyEngine?(project?: string): PanGlossEngine | undefined;
  /** Writing systems from the ready engine (`ready.writingSystems`, `#1745`), when available. */
  writingSystems?(project?: string): WsInfo[] | undefined;
  /** The projects a span may go to and the default one, as search routes them (#95). Syncs `vern.grammarProjects`. */
  routing(): Promise<{ catalog: readonly CatalogProject[]; defaultProject?: string }>;
  /** A project's name and index (the open project when none is named); undefined when it is not open. */
  grammar(project?: string): { name: string; source: string; index: ProjectIndex } | undefined;
  /** What to call a project, by its copy or its own file (`ProjectNames`). */
  label(project: string): string;
  /** The same for a message that also reaches the log. */
  sharedLabel(project: string): string;
  /** The added words of a project (the open one when none is named) and the file that holds them. */
  addedWords(project?: string): { doc: LexiconDocument | undefined; file: string } | undefined;
  /** Called when PanGloss takes new Added stems for a project, so the host can drop its cached roots doc. */
  onRootsChanged?: (project?: string) => void;
  /** Opens the file of the added words of a project (the open one when none is named). */
  editAddedWords(project?: string): Promise<void>;
  /** Opens the stem form pre-populated for one added stem and updates it in place (#714). */
  updateAddedStem?(id: string, project?: string): Promise<void>;
  /** Removes one added stem from the roots file with an Undo toast (#714). */
  removeAddedStem?(id: string, project?: string): Promise<void>;
  /** A line for the Vern output channel. */
  log(line: string): void;
  /** Webview method names in call order, for the integration test. */
  rpcCalls: (keyof Api)[];
  /** Typed project lifecycle events from `ProjectRegistry`. */
  onProjectEvent?: (listener: (event: ProjectEvent) => void) => vscode.Disposable;
  /** Open document records, cached outlines, and the shared slice scheduler. */
  openDocs: OpenDocuments<vscode.TextDocument>;
}

export interface AnalysisFeature {
  /** The last full analysis the panel or a command produced. */
  lastAnalysis(): WordAnalysis | undefined;
  /** The word list of the last selection or whole-document run. */
  lastSelection(): SelectionState | undefined;
  /** Forget every computed result: the engine or its settings changed. */
  invalidate(): void;
  /** The project was closed (#494): the panel is closed and the last results are forgotten. */
  close(): void;
  /** Whether `vern.analysis.documentSelector` matches the document: the documents Vern reads as vernacular. */
  isVernDocument(doc: vscode.TextDocument): boolean;
  /**
   * The roots file of `projects` changed on disk without a running serve taking it: re-read the shown word when
   * visible (or mark it stale until shown), or just redraw cards when `reanalyze` is false.
   */
  rootsChanged(projects: readonly string[], opts?: { reanalyze?: boolean }): void;
}

const SELECTOR_KEY = "analysis.documentSelector";
const OPEN = "vern.showAnalysis";
const OPEN_DOCUMENT = "vern.showDocumentAnalysis";

/**
 * Resolves headwords for every entry GUID referenced in `analysis` via a single batched
 * `engine.lexiconEntry({ entryIds })` call (`PanGloss #1751`), falling back to `index` only when the
 * engine is unavailable, lacks `lexiconEntry`, or returns an error.
 */
export async function headwordsFromEngine(
  engine: LexiconEntryCapable | undefined,
  analysis: WordAnalysis,
  ws: readonly WsInfo[],
  index?: Pick<ProjectIndex, "entry">,
  signal?: AbortSignal,
): Promise<Headwords> {
  const entryIds: string[] = [];
  const seen = new Set<string>();
  for (const x of analysis.analyses) {
    for (const m of x.morphs) {
      if (!m.entryId) continue;
      const key = m.entryId.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      entryIds.push(m.entryId);
    }
  }
  if (entryIds.length === 0) return {};
  if (canLexiconEntry(engine)) {
    const res = await engine.lexiconEntry({
      entryIds,
      ...(signal ? { signal } : {}),
    });
    if (res.ok) {
      const byId = new Map<string, Entry>();
      for (const item of res.value.entries) {
        byId.set(item.id.toLowerCase(), entryFromLexiconItem(item));
      }
      return headwordsOf(analysis, (id) => byId.get(id.toLowerCase()), ws);
    }
  }
  if (signal?.aborted) return {};
  return index ? headwordsOf(analysis, (id) => index.entry(id), ws) : {};
}

/** The analysis panel (#9), its entry card (#10) and the vernacular hover. */
export function register(context: vscode.ExtensionContext, deps: AnalysisDeps): AnalysisFeature {
  const { session } = deps;
  let panel: vscode.WebviewPanel | undefined;
  let last: WordAnalysis | undefined;
  /** The cached copy an untargeted default-project engine listener was attached to (#718). */
  let boundDefaultCopy: string | undefined;

  const grammarKey = () => session.project?.cachedPath;
  const hasProject = () => grammarKey() !== undefined && session.index !== undefined;

  const dropIfStaleDefault = () => {
    if (boundDefaultCopy !== undefined && grammarKey() !== boundDefaultCopy) {
      boundDefaultCopy = undefined;
      controller.invalidate();
    }
  };

  const controller = new AnalysisController({
    // Cursor and hover work stays quiet when no project is open: no warning popups.
    analyzer: async (project) => {
      if (!hasProject()) return undefined;
      const copy = project ?? grammarKey();
      const engine = await deps.ensureEngine(project);
      // Only bind if the default copy did not move across the await (#718).
      if (project === undefined && engine && copy !== undefined && grammarKey() === copy) {
        boundDefaultCopy = copy;
      }
      return engine;
    },
    stillOpen: (project) => deps.grammar(project) !== undefined,
    visible: () => panel !== undefined,
    onLexicon: (project) => {
      const bound = project ?? boundDefaultCopy;
      // Guard against a stale unbound listener firing before the project event arrives (#718).
      if (project === undefined && bound !== undefined && grammarKey() !== bound) {
        boundDefaultCopy = undefined;
        controller.invalidate();
        deps.onRootsChanged?.(bound);
        return;
      }
      deps.onRootsChanged?.(bound);
    },
    onChange: () => {
      const a = controller.state.analysis;
      if (a && a.detail === "full") last = a;
      void panel?.webview.postMessage({ type: "vern.changed" });
    },
  });
  context.subscriptions.push({ dispose: () => controller.dispose() });
  if (deps.onProjectEvent) {
    context.subscriptions.push(
      deps.onProjectEvent((e) => {
        if (e.kind === "opened" && e.oldCopy !== undefined && e.oldCopy !== e.newCopy) {
          boundDefaultCopy = undefined;
          controller.invalidate();
        } else if (e.kind === "reloaded" || e.kind === "closed") {
          boundDefaultCopy = undefined;
          controller.invalidate();
        }
      }),
    );
  }

  /** The configured selector. */
  function selector(): vscode.DocumentSelector {
    return (
      vscode.workspace.getConfiguration("vern").get<vscode.DocumentFilter[]>(SELECTOR_KEY) ?? []
    );
  }
  const isVernDoc = (doc: vscode.TextDocument) =>
    !isVernData(doc.uri.fsPath) && vscode.languages.match(selector(), doc) > 0;

  // The words of a document are search's words (extractors, language resolution, `segment`).
  const code = loadCodeExtractors(context.extensionPath);
  /**
   * What reading routed words needs: where each span goes (`chooseGrammar`, as search does) and how to
   * reach that project's segmenter. `quiet` (hover, cursor follow: nothing the user asked for) never pops
   * up an error; the failure goes to the output channel and there are no words.
   */
  async function wordRouting(quiet: boolean): Promise<WordRouting | undefined> {
    let sources: Awaited<ReturnType<LanguageHost["sourcesResolver"]>>;
    try {
      sources = await deps.languages.sourcesResolver();
    } catch (e) {
      const message = `Vern: cannot read the language settings: ${e instanceof Error ? e.message : String(e)}`;
      if (quiet) deps.log(message);
      else void vscode.window.showErrorMessage(message);
      return undefined;
    }
    const { catalog, defaultProject } = await deps.routing();
    const read = sources;
    return {
      catalog,
      ...(defaultProject ? { defaultProject } : {}),
      ...(read ? { sources: (f: SourceFile) => read({ path: f.path, text: f.text }) } : {}),
      async segmenterOf(project) {
        const engine = await (quiet ? deps.quietEngine(project) : deps.ensureEngine(project));
        return engine
          ? { ok: true, value: engine }
          : {
              ok: false,
              error: {
                code: "no_project",
                message: `the engine for ${deps.sharedLabel(project)} is not available`,
              },
            };
      },
    };
  }
  // Used only by explicit selection/document analysis commands: `routedWordsOfText` extracts full-file raw offsets before clipping to `range`.
  const sourceOf = (doc: vscode.TextDocument): SourceFile => ({
    path: doc.uri.fsPath,
    text: doc.getText(),
    languageId: doc.languageId,
  });
  const rangeOf = (doc: vscode.TextDocument, w: RoutedWord) =>
    new vscode.Range(doc.positionAt(w.start), doc.positionAt(w.end));

  /** The word under `pos` with its range and project; `unrouted` where the text is in a language no project has. */
  async function wordAt(
    doc: vscode.TextDocument,
    pos: vscode.Position,
    how: { quiet: boolean; signal?: AbortSignal } = { quiet: false },
  ): Promise<
    { hit?: { word: string; project: string; range: vscode.Range }; unrouted?: true } | undefined
  > {
    if (how.signal?.aborted) return undefined;
    const prepared = await prepareDocumentBlocks(deps.openDocs, doc, code, {
      ...(how.signal ? { signal: how.signal } : {}),
      priority: "interactive",
    });
    if (!prepared?.isCurrent(how.signal)) return undefined;
    const offset = doc.offsetAt(pos);
    const idx = prepared.outline.indexAt(offset);
    if (idx < 0) return undefined;
    const reading = await prepared.readBlock(idx, {
      ...(how.signal ? { signal: how.signal } : {}),
      checkAnyway: false,
      priority: "interactive",
    });
    if (!reading || reading.skipped || !prepared.isCurrent(how.signal)) return undefined;
    const routing = await wordRouting(how.quiet);
    if (!routing || !prepared.isCurrent(how.signal)) return undefined;
    const r = await routedWordInExtraction(
      reading,
      { path: doc.uri.fsPath, headText: prepared.headText, languageId: doc.languageId },
      offset,
      {
        routing,
        ...(how.signal ? { signal: how.signal } : {}),
      },
    );
    if (!r.ok || !prepared.isCurrent(how.signal)) return undefined;
    const w = r.value.word;
    if (w) return { hit: { word: w.text, project: w.project, range: rangeOf(doc, w) } };
    return r.value.unrouted ? { unrouted: true } : undefined;
  }

  /** The unique vernacular words in a range (the whole document by default), each with its project, and how many words had no language marked. */
  async function selectionWords(
    doc: vscode.TextDocument,
    range?: vscode.Range,
    how: { quiet: boolean; signal?: AbortSignal } = { quiet: false },
  ): Promise<{ words: Target[]; skippedNoLanguage: number }> {
    const routing = await wordRouting(how.quiet);
    if (!routing) return { words: [], skippedNoLanguage: 0 };
    const r = await routedWordsOfText(sourceOf(doc), {
      routing,
      code,
      ...(how.signal ? { signal: how.signal } : {}),
      ...(range ? { range: [doc.offsetAt(range.start), doc.offsetAt(range.end)] as const } : {}),
    });
    if (!r.ok) {
      // A cancelled read is not a failure; a quiet one is logged, not shown.
      if (how.signal?.aborted) return { words: [], skippedNoLanguage: 0 };
      if (how.quiet) deps.log(`Vern: ${r.error.message}`);
      else void vscode.window.showErrorMessage(`Vern: ${r.error.message}`);
      return { words: [], skippedNoLanguage: 0 };
    }
    // One entry per (project, word); the controller dedupes the same way.
    return {
      words: r.value.words.map((w) => ({ word: w.text, project: w.project })),
      skippedNoLanguage: r.value.unroutedNoLanguageWords,
    };
  }

  function wsForProject(
    project: string | undefined,
    ready: PanGlossEngine | undefined,
    index: ProjectIndex | undefined,
  ): WsInfo[] {
    const fromHost = deps.writingSystems?.(project);
    if (fromHost) return fromHost;
    const fromReady = ready?.state.kind === "ready" ? wsInfoFromReady(ready.state) : undefined;
    return fromReady ?? index?.ws() ?? [];
  }

  async function state(): Promise<PanelState> {
    dropIfStaleDefault();
    const c = controller.state;
    // What is shown came from the project its span went to, which may not be the open one.
    const shown = deps.grammar(c.analysisProject);
    const project =
      shown?.name ??
      (session.project ? basename(session.project.sourcePath, ".fwdata") : undefined);
    const index = shown?.index ?? session.index;
    const ready = deps.readyEngine?.(c.analysisProject);
    const ws = wsForProject(c.analysisProject, ready, index);
    const headwords = c.analysis ? await headwordsFromEngine(ready, c.analysis, ws, index) : {};
    const supplied = c.analysis?.analyses.some((x) => x.morphs.some((m) => m.suppliedEntry));
    const added = supplied ? deps.addedWords(c.analysisProject) : undefined;
    return {
      ...(project ? { project } : {}),
      ws,
      ...(c.analysis && supplied ? addedStemState(c.analysis, added) : {}),
      ...(Object.keys(headwords).length > 0 ? { headwords } : {}),
      ...(c.analysis ? { analysis: c.analysis } : {}),
      ...(c.selection
        ? {
            selection: withProjects(
              c.selection,
              (p) => {
                const g = deps.grammar(p);
                if (!g) return undefined;
                const wsFor = deps.writingSystems?.(p);
                return wsFor ? { ...g, ws: wsFor } : g;
              },
              deps.label,
              session.project?.cachedPath,
            ),
          }
        : {}),
      ...(c.busy ? { busy: true } : {}),
      ...(c.message ? { message: c.message } : {}),
    };
  }

  function openPanel(): vscode.WebviewPanel {
    if (panel) {
      panel.reveal(vscode.ViewColumn.Beside, true);
      return panel;
    }
    const handlers: Handlers = {
      "analysis.current": () => {
        return state();
      },
      "entry.get": ({ id }) => {
        const p = controller.state.analysisProject;
        return entryFromEngine(deps.readyEngine?.(p), id, deps.grammar(p)?.index ?? session.index);
      },
      "link.copy": async ({ link }) => {
        await vscode.env.clipboard.writeText(link);
        return null;
      },
      "stems.edit": async () => {
        await deps.editAddedWords(controller.state.analysisProject);
        return null;
      },
      "stems.update": async ({ id }) => {
        await deps.updateAddedStem?.(id, controller.state.analysisProject);
        return null;
      },
      "stems.remove": async ({ id }) => {
        await deps.removeAddedStem?.(id, controller.state.analysisProject);
        return null;
      },
      "analysis.show": async ({ word, project }) => {
        await controller.showNow(word, project);
        return null;
      },
    };
    const p = openWebviewPanel(context, {
      viewType: "vern.analysis",
      title: "Vern: Analysis",
      dir: "webview",
      script: "webview",
      handlers,
      onCall: (m) => deps.rpcCalls.push(m as keyof Api),
      onDispose: () => (panel = undefined),
    });
    panel = p;
    controller.catchUp();
    return p;
  }

  async function wordAtCursor(): Promise<{ target: Target } | { unrouted: true } | undefined> {
    const editor = deps.editors.active();
    if (!editor) return undefined;
    const sel = editor.selection;
    if (!sel.isEmpty) {
      const first = (await selectionWords(editor.document, sel)).words[0];
      return first ? { target: first } : undefined;
    }
    const at = await wordAt(editor.document, sel.active);
    if (at?.unrouted) {
      void vscode.window.showInformationMessage(
        "Vern: no Vern project matches the language of this text, so there is no analysis.",
      );
      return { unrouted: true };
    }
    return at?.hit ? { target: { word: at.hit.word, project: at.hit.project } } : undefined;
  }

  async function showAnalysis(arg?: { word?: string; project?: string }): Promise<void> {
    if (!arg?.word) {
      const editor = deps.editors.active();
      if (editor && !editor.selection.isEmpty && isVernDoc(editor.document)) {
        await showWords(await selectionWords(editor.document, editor.selection), "selection");
        return;
      }
    }
    const found = arg?.word
      ? { target: { word: arg.word, ...(arg.project ? { project: arg.project } : {}) } }
      : await wordAtCursor();
    if (!found) {
      void vscode.window.showInformationMessage("Vern: put the cursor in a word.");
      return;
    }
    if ("unrouted" in found) return;
    const { target } = found;
    if (!hasProject()) {
      void vscode.window.showWarningMessage("Vern: pick a FieldWorks project first.");
      return;
    }
    // Computed before the panel opens, so the page's first request already has the answer.
    // The panel opens while the request is still pending: the caret events its opening raises are the command's own.
    await controller.showNow(
      target.word,
      target.project,
      originOf(deps.editors.active()),
      openPanel,
    );
  }

  /** Every word of the active document in a plain parse (L1). */
  async function showDocumentAnalysis(): Promise<void> {
    const doc = deps.editors.active()?.document;
    if (!doc) {
      void vscode.window.showInformationMessage("Vern: open a document first.");
      return;
    }
    if (!isVernDoc(doc)) {
      void vscode.window.showInformationMessage(
        "Vern: this is not a vernacular document (see vern.analysis.documentSelector).",
      );
      return;
    }
    await showWords(await selectionWords(doc), "document");
  }

  async function showWords(
    read: { words: Target[]; skippedNoLanguage: number },
    scope: "selection" | "document",
  ): Promise<void> {
    if (!hasProject()) {
      void vscode.window.showWarningMessage("Vern: pick a FieldWorks project first.");
      return;
    }
    const { words, skippedNoLanguage } = read;
    if (words.length === 0) {
      if (skippedNoLanguage > 0) {
        const count = skippedNoLanguage.toLocaleString("en");
        const singular = skippedNoLanguage === 1;
        const message =
          scope === "document"
            ? `Vern: ${count} ${singular ? "word" : "words"} in this document ${singular ? "has" : "have"} no language marked and ${singular ? "was" : "were"} skipped.`
            : `Vern: ${count} selected ${singular ? "word" : "words"} ${singular ? "has" : "have"} no language marked and ${singular ? "was" : "were"} skipped.`;
        void vscode.window.showInformationMessage(message);
        return;
      }
      void vscode.window.showInformationMessage("Vern: no vernacular words there.");
      return;
    }
    const only = words[0];
    // Taken before the panel opens, which may change the active editor.
    const origin = originOf(deps.editors.active());
    openPanel();
    if (only && words.length === 1 && scope === "selection" && skippedNoLanguage === 0)
      await controller.showNow(only.word, only.project, origin);
    else
      await controller.selection(words, {
        scope,
        ...(skippedNoLanguage > 0 ? { skippedNoLanguage } : {}),
      });
  }

  /** Cursor or selection moved in a vernacular document while the panel is open. */
  /** A caret that moves faster than a read finishes: only the last move is read, the earlier ones aborted. */
  const followLatest = new LatestOnly(150);

  /** Where a command was made from: the caret events that same place raises (a panel opening) are not a move. */
  function originOf(editor: EditorView | undefined): string | undefined {
    if (!editor) return undefined;
    const { start, end } = editor.selection;
    return caretOrigin(editor.document.uri.toString(), start, end);
  }

  /** Caret or selection moved: after a pause, read the word or words there and show them. */
  function follow(editor: EditorView | undefined): void {
    followLatest.cancel();
    if (!panel || !editor || !hasProject() || !isVernDoc(editor.document)) return;
    // What the caret reads must not undo a command given after the caret moved.
    const since = controller.asked;
    const origin = originOf(editor);
    followLatest.run((signal) => followNow(editor, signal, since, origin));
  }

  async function followNow(
    editor: EditorView,
    signal: AbortSignal,
    since: number,
    origin: string | undefined,
  ): Promise<void> {
    if (!panel || !hasProject()) return;
    const doc = editor.document;
    const sel = editor.selection;
    const how = { quiet: true, signal };
    if (sel.isEmpty) {
      const at = await wordAt(doc, sel.active, how);
      if (at?.hit && !signal.aborted) controller.cursor(at.hit.word, at.hit.project, since, origin);
      return;
    }
    const { words, skippedNoLanguage } = await selectionWords(doc, sel, how);
    if (signal.aborted || words.length === 0) return;
    if (words.length === 1 && skippedNoLanguage === 0)
      controller.cursor(words[0]?.word, words[0]?.project, since, origin);
    else
      void controller.selection(words, {
        since,
        origin,
        ...(skippedNoLanguage > 0 ? { skippedNoLanguage } : {}),
      });
  }

  let hover: vscode.Disposable | undefined;
  function registerHover(): void {
    hover?.dispose();
    hover = vscode.languages.registerHoverProvider(selector(), {
      async provideHover(doc, pos, token) {
        if (!hasProject() || doc.isClosed) return undefined;
        const startVersion = doc.version;
        const rec = deps.openDocs.ensure(doc);
        if (!rec) return undefined;
        const scoped = rec.scope(token);
        try {
          const at = await wordAt(doc, pos, { quiet: true, signal: scoped.signal });
          if (!at?.hit || token.isCancellationRequested || scoped.signal.aborted) return undefined;
          if (!rec.isCurrent(startVersion)) return undefined;
          const { word, range, project } = at.hit;
          const r = await controller
            .lookup(word, "full", project, scoped.signal)
            .catch((e: unknown) => ({
              ok: false as const,
              error: { message: e instanceof Error ? e.message : String(e) },
            }));
          // The project may have been closed while the answer was being read: nothing is drawn then (#494).
          if (!r || token.isCancellationRequested || scoped.signal.aborted || !hasProject())
            return undefined;
          if (!rec.isCurrent(startVersion)) return undefined;
          if (!r.ok)
            return new vscode.Hover(
              new vscode.MarkdownString(`Vern: ${md(r.error.message)}`),
              range,
            );
          const a = r.value;
          const index = deps.grammar(project)?.index;
          const ready = deps.readyEngine?.(project);
          const open = `command:${OPEN}?${encodeURIComponent(JSON.stringify([{ word, project }]))}`;
          const hws = wsForProject(project, ready, index);
          const heads = await headwordsFromEngine(ready, a, hws, index, scoped.signal);
          if (token.isCancellationRequested || scoped.signal.aborted || !hasProject())
            return undefined;
          if (!rec.isCurrent(startVersion)) return undefined;
          const text = new vscode.MarkdownString(hoverHtml(a, hws, open, heads));
          text.supportHtml = true;
          text.isTrusted = { enabledCommands: [OPEN] };
          return new vscode.Hover(text, range);
        } finally {
          scoped.dispose();
        }
      },
    });
  }
  registerHover();

  context.subscriptions.push(
    { dispose: () => hover?.dispose() },
    { dispose: () => followLatest.cancel() },
    vscode.commands.registerCommand(OPEN, showAnalysis),
    vscode.commands.registerCommand(OPEN_DOCUMENT, showDocumentAnalysis),
    // Every visible Rich editor reports its caret, after an edit too: only the active one is followed.
    deps.editors.onDidChangeSelection((e) => {
      if (!e.live || deps.editors.isActive(e)) follow(e);
    }),
    deps.editors.onDidChangeActive((e) => follow(e)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(`vern.${SELECTOR_KEY}`)) registerHover();
    }),
  );

  return {
    isVernDocument: isVernDoc,
    lastAnalysis: () => last,
    lastSelection: () => controller.state.selection,
    invalidate: () => {
      boundDefaultCopy = undefined;
      controller.invalidate();
      deps.openDocs.invalidate();
    },
    close: () => {
      followLatest.cancel();
      panel?.dispose();
      last = undefined;
      boundDefaultCopy = undefined;
      controller.invalidate();
      deps.openDocs.invalidate();
    },
    rootsChanged: (projects, opts) => {
      if (projects.length === 0) return;
      dropIfStaleDefault();
      const matches = (p?: string) => {
        const resolved = p ?? session.project?.cachedPath;
        return resolved !== undefined && projects.includes(resolved);
      };
      if (opts?.reanalyze === false) {
        const c = controller.state;
        const hit =
          (c.analysis !== undefined && matches(c.analysisProject)) ||
          c.selection?.items.some((i) => matches(i.project)) === true;
        if (hit) void panel?.webview.postMessage({ type: "vern.changed" });
        return;
      }
      controller.rootsChanged(matches);
    },
  };
}
