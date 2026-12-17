import { basename } from "node:path";
import {
  type CatalogProject,
  extractSource,
  type PanGlossEngine,
  type Result,
  type RoutedWord,
  routedWordInExtraction,
  routedWordsOfText,
  type SourceFile,
  type WordAnalysis,
  type WordRouting,
} from "@vern/engine";
import {
  type BlockOutline,
  blockFormatOf,
  drive,
  type Extraction,
  type Extractor,
  formatFor,
  RANGE_CHARS,
  rangeText,
  readBlock,
  scanBlocks,
  type TextSource,
} from "@vern/extract";
import type { ProjectIndex } from "@vern/fieldworks";
import {
  type Api,
  type Handlers,
  headwordsOf,
  type PanelState,
  type SelectionState,
} from "@vern/ui/host";
import * as vscode from "vscode";
import { AnalysisController, caretOrigin, type Target } from "../analysis-controller.ts";
import { loadCodeExtractors } from "../code-extractors.ts";
import { hoverHtml, md } from "../hover-text.ts";
import type { LanguageHost } from "../language-host.ts";
import { LatestOnly } from "../latest-only.ts";
import { type OpenDocuments, scopeSignal } from "../open-documents.ts";
import { textSourceOf } from "../open-documents-adapter.ts";
import type { ProjectSession } from "../project-session.ts";
import { withProjects } from "../selection-projects.ts";
import { openWebviewPanel } from "../webview-panel.ts";

/** What the feature needs from the extension. */
export interface AnalysisDeps {
  /** The engine loaded on a project's copy (the open project when none is named); may prompt the user to pick a project. */
  ensureEngine(project?: string): Promise<PanGlossEngine | undefined>;
  session: ProjectSession;
  /** Language per span: what counts as vernacular is what search counts. */
  languages: LanguageHost;
  /** The same, for work the user did not ask for (hover, cursor follow): a failure is logged, never shown. */
  quietEngine(project?: string): Promise<PanGlossEngine | undefined>;
  /** The projects a span may go to and the default one, as search routes them (#95). Syncs `vern.grammarProjects`. */
  routing(): Promise<{ catalog: readonly CatalogProject[]; defaultProject?: string }>;
  /** A project's name and index (the open project when none is named); undefined when it is not open. */
  grammar(project?: string): { name: string; index: ProjectIndex } | undefined;
  /** A line for the Vern output channel. */
  log(line: string): void;
  /** The dictionary tag a span's languages stand for when no grammar covers it (quiet word reading for spelling only). */
  dictionaryTagOf?(languages: readonly string[]): string | undefined;
  /** PanGloss can take dictionary packs; false keeps those spans unread (no engine starts for them) and says so once. */
  dictionaryReady?(): Promise<boolean>;
  /** Webview method names in call order, for the integration test. */
  rpcCalls: (keyof Api)[];
  /** Open document records and cached outlines; falls back to transient line-range reads when absent. */
  openDocs?:
    | OpenDocuments<vscode.TextDocument>
    | (() => OpenDocuments<vscode.TextDocument> | undefined);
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
  /** Every vernacular word of the document with its project, quietly (a failure is logged, never shown). Empty when cancelled. */
  quietWords(
    doc: vscode.TextDocument,
    signal?: AbortSignal,
    /** Offsets to read (whole lines); absent: the whole document (#103). */
    range?: readonly [number, number],
  ): Promise<RoutedWord[]>;
  /**
   * What the latest quiet read of the document found no grammar for: the languages of the spans no project covers
   * (empty: those spans declare none). Undefined when that read had no such span. For the spell status item (#225).
   */
  unroutedOf(
    doc: vscode.TextDocument,
  ): { languages: readonly string[]; noLanguageWords: number } | undefined;
  /** The latest quiet read of the document failed (its project's engine could not start, or the language settings are unreadable). */
  readFailed(doc: vscode.TextDocument): boolean;
}

const SELECTOR_KEY = "analysis.documentSelector";
const OPEN = "vern.showAnalysis";
const OPEN_DOCUMENT = "vern.showDocumentAnalysis";
const FRONT_MATTER_HEAD_MAX = 256 * 1024;
const FORMAT_HEAD_LINES = 200;

function headForFormat(source: TextSource): string {
  if (source.length === 0 || source.lineCount === 0) return "";
  // A YAML front-matter opener (`---`) on line 0 cannot exceed RANGE_CHARS; skip giant single lines.
  if (source.offsetAt(1) > RANGE_CHARS) return "";
  const cap = Math.min(RANGE_CHARS, source.length);
  let to = Math.min(FORMAT_HEAD_LINES, source.lineCount, source.lineAt(cap) + 1);
  if (to > 1 && source.offsetAt(to) > RANGE_CHARS) to--;
  return source.text(0, to);
}

function headTextFor(source: TextSource, outline: BlockOutline, head: string | undefined): string {
  if (outline.frontMatterEnd <= 0) return "";
  const end = Math.min(outline.frontMatterEnd, FRONT_MATTER_HEAD_MAX);
  if (head !== undefined && end <= head.length) return head.slice(0, end);
  return rangeText(source, 0, end);
}

/** The analysis panel (#9), its entry card (#10) and the vernacular hover. */
export function register(context: vscode.ExtensionContext, deps: AnalysisDeps): AnalysisFeature {
  const { session } = deps;
  const getOpenDocs = () => (typeof deps.openDocs === "function" ? deps.openDocs() : deps.openDocs);
  let panel: vscode.WebviewPanel | undefined;
  let last: WordAnalysis | undefined;
  let seenKey: string | undefined;

  const grammarKey = () => session.project?.cachedPath;
  const hasProject = () => grammarKey() !== undefined && session.index !== undefined;

  const controller = new AnalysisController({
    // Cursor and hover work stays quiet when no project is open: no warning popups.
    analyzer: async (project) => (hasProject() ? await deps.ensureEngine(project) : undefined),
    stillOpen: (project) => deps.grammar(project) !== undefined,
    onChange: () => {
      const a = controller.state.analysis;
      if (a && a.detail === "full") last = a;
      void panel?.webview.postMessage({ type: "vern.changed" });
    },
  });
  context.subscriptions.push({ dispose: () => controller.dispose() });

  /** A different project or a reload makes the old results wrong; drop them before use. */
  function syncGrammar(): void {
    const key = grammarKey();
    if (key !== seenKey) {
      const first = seenKey === undefined;
      seenKey = key;
      if (!first) controller.invalidate();
    }
  }

  /** The configured selector. */
  function selector(): vscode.DocumentSelector {
    return (
      vscode.workspace.getConfiguration("vern").get<vscode.DocumentFilter[]>(SELECTOR_KEY) ?? []
    );
  }
  const isVernDoc = (doc: vscode.TextDocument) => vscode.languages.match(selector(), doc) > 0;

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
                message: `the engine for ${deps.grammar(project)?.name ?? project} is not available`,
              },
            };
      },
    };
  }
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
    const startVersion = doc.version;
    const rec = getOpenDocs()?.of(doc);
    const source = rec ? rec.source() : textSourceOf(doc);
    const lower = doc.uri.fsPath.toLowerCase();
    const head =
      lower.endsWith(".md") || lower.endsWith(".markdown") ? headForFormat(source) : undefined;
    const reader = formatFor(doc.uri.fsPath, doc.languageId, head);
    if (!reader) return undefined;
    let extractor: Extractor;
    if ("extractor" in reader) {
      extractor = reader.extractor;
    } else {
      try {
        extractor = await code.get(reader.code);
      } catch {
        return undefined;
      }
    }
    if (how.signal?.aborted || doc.version !== startVersion) return undefined;
    const format = blockFormatOf(extractor);
    const outline = rec
      ? await rec.outline(format, how.signal)
      : await drive(scanBlocks(source, format, { signal: how.signal }), { signal: how.signal });
    if (!outline || how.signal?.aborted || doc.version !== startVersion) return undefined;
    const offset = doc.offsetAt(pos);
    const idx = outline.indexAt(offset);
    if (idx < 0) return undefined;
    const reading = readBlock(source, outline, idx, {
      ...(how.signal ? { signal: how.signal } : {}),
      checkAnyway: false,
    });
    if (!reading || reading.skipped || how.signal?.aborted || doc.version !== startVersion)
      return undefined;
    const headText = headTextFor(source, outline, head);
    const routing = await wordRouting(how.quiet);
    if (!routing || how.signal?.aborted || doc.version !== startVersion) return undefined;
    const r = await routedWordInExtraction(
      reading,
      { path: doc.uri.fsPath, headText, languageId: doc.languageId },
      offset,
      {
        routing,
        ...(how.signal ? { signal: how.signal } : {}),
      },
    );
    if (!r.ok || how.signal?.aborted || doc.version !== startVersion) return undefined;
    const w = r.value.word;
    if (w) return { hit: { word: w.text, project: w.project, range: rangeOf(doc, w) } };
    return r.value.unrouted ? { unrouted: true } : undefined;
  }

  /** The unique vernacular words in a range (the whole document by default), each with its project. */
  async function selectionWords(
    doc: vscode.TextDocument,
    range?: vscode.Range,
    how: { quiet: boolean; signal?: AbortSignal } = { quiet: false },
  ): Promise<Target[]> {
    const routing = await wordRouting(how.quiet);
    if (!routing) return [];
    const r = await routedWordsOfText(sourceOf(doc), {
      routing,
      code,
      ...(how.signal ? { signal: how.signal } : {}),
      ...(range ? { range: [doc.offsetAt(range.start), doc.offsetAt(range.end)] as const } : {}),
    });
    if (!r.ok) {
      // A cancelled read is not a failure; a quiet one is logged, not shown.
      if (how.signal?.aborted) return [];
      if (how.quiet) deps.log(`Vern: ${r.error.message}`);
      else void vscode.window.showErrorMessage(`Vern: ${r.error.message}`);
      return [];
    }
    // One entry per (project, word); the controller dedupes the same way.
    return r.value.words.map((w) => ({ word: w.text, project: w.project }));
  }

  function state(): PanelState {
    syncGrammar();
    const c = controller.state;
    // What is shown came from the project its span went to, which may not be the open one.
    const shown = deps.grammar(c.analysisProject);
    const project =
      shown?.name ??
      (session.project ? basename(session.project.sourcePath, ".fwdata") : undefined);
    const index = shown?.index ?? session.index;
    const ws = index?.ws() ?? [];
    const headwords =
      c.analysis && index ? headwordsOf(c.analysis, (id) => index.entry(id), ws) : {};
    return {
      ...(project ? { project } : {}),
      ws,
      ...(Object.keys(headwords).length > 0 ? { headwords } : {}),
      ...(c.analysis ? { analysis: c.analysis } : {}),
      ...(c.selection
        ? { selection: withProjects(c.selection, deps.grammar, session.project?.cachedPath) }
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
        return (
          deps.grammar(controller.state.analysisProject)?.index.entry(id) ??
          session.index?.entry(id)
        );
      },
      "link.copy": async ({ link }) => {
        await vscode.env.clipboard.writeText(link);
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
    return p;
  }

  async function wordAtCursor(): Promise<Target | undefined> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return undefined;
    const sel = editor.selection;
    if (!sel.isEmpty) return (await selectionWords(editor.document, sel))[0];
    const at = await wordAt(editor.document, sel.active);
    if (at?.unrouted)
      void vscode.window.showInformationMessage(
        "Vern: no Vern project matches the language of this text, so there is no analysis.",
      );
    return at?.hit && { word: at.hit.word, project: at.hit.project };
  }

  async function showAnalysis(arg?: { word?: string; project?: string }): Promise<void> {
    if (!arg?.word) {
      const editor = vscode.window.activeTextEditor;
      if (editor && !editor.selection.isEmpty && isVernDoc(editor.document)) {
        await showWords(await selectionWords(editor.document, editor.selection), "selection");
        return;
      }
    }
    const target: Target | undefined = arg?.word
      ? { word: arg.word, ...(arg.project ? { project: arg.project } : {}) }
      : await wordAtCursor();
    if (!target) {
      void vscode.window.showInformationMessage("Vern: put the cursor in a word.");
      return;
    }
    if (!hasProject()) {
      void vscode.window.showWarningMessage("Vern: pick a FieldWorks project first.");
      return;
    }
    syncGrammar();
    // Computed before the panel opens, so the page's first request already has the answer.
    // The panel opens while the request is still pending: the caret events its opening raises are the command's own.
    await controller.showNow(
      target.word,
      target.project,
      originOf(vscode.window.activeTextEditor),
      openPanel,
    );
  }

  /** Every word of the active document in a plain parse (L1). */
  async function showDocumentAnalysis(): Promise<void> {
    const doc = vscode.window.activeTextEditor?.document;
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

  async function showWords(words: Target[], scope: "selection" | "document"): Promise<void> {
    if (!hasProject()) {
      void vscode.window.showWarningMessage("Vern: pick a FieldWorks project first.");
      return;
    }
    if (words.length === 0) {
      void vscode.window.showInformationMessage("Vern: no vernacular words there.");
      return;
    }
    syncGrammar();
    const only = words[0];
    // Taken before the panel opens, which may change the active editor.
    const origin = originOf(vscode.window.activeTextEditor);
    openPanel();
    if (only && words.length === 1 && scope === "selection")
      await controller.showNow(only.word, only.project, origin);
    else await controller.selection(words, { scope });
  }

  /** Cursor or selection moved in a vernacular document while the panel is open. */
  /** A caret that moves faster than a read finishes: only the last move is read, the earlier ones aborted. */
  const followLatest = new LatestOnly(150);

  /** Where a command was made from: the caret events that same place raises (a panel opening) are not a move. */
  function originOf(editor: vscode.TextEditor | undefined): string | undefined {
    if (!editor) return undefined;
    const { start, end } = editor.selection;
    return caretOrigin(editor.document.uri.toString(), start, end);
  }

  /** Caret or selection moved: after a pause, read the word or words there and show them. */
  function follow(editor: vscode.TextEditor | undefined): void {
    followLatest.cancel();
    if (!panel || !editor || !hasProject() || !isVernDoc(editor.document)) return;
    // What the caret reads must not undo a command given after the caret moved.
    const since = controller.asked;
    const origin = originOf(editor);
    followLatest.run((signal) => followNow(editor, signal, since, origin));
  }

  async function followNow(
    editor: vscode.TextEditor,
    signal: AbortSignal,
    since: number,
    origin: string | undefined,
  ): Promise<void> {
    if (!panel || !hasProject()) return;
    syncGrammar();
    const doc = editor.document;
    const sel = editor.selection;
    const how = { quiet: true, signal };
    if (sel.isEmpty) {
      const at = await wordAt(doc, sel.active, how);
      if (at?.hit && !signal.aborted) controller.cursor(at.hit.word, at.hit.project, since, origin);
      return;
    }
    const words = await selectionWords(doc, sel, how);
    if (signal.aborted || words.length === 0) return;
    if (words.length === 1) controller.cursor(words[0]?.word, words[0]?.project, since, origin);
    else void controller.selection(words, { since, origin });
  }

  let hover: vscode.Disposable | undefined;
  function registerHover(): void {
    hover?.dispose();
    hover = vscode.languages.registerHoverProvider(selector(), {
      async provideHover(doc, pos, token) {
        if (!hasProject()) return undefined;
        syncGrammar();
        const startVersion = doc.version;
        const rec = getOpenDocs()?.of(doc);
        const scoped = rec ? rec.scope(token) : scopeSignal(undefined, token);
        try {
          const at = await wordAt(doc, pos, { quiet: true, signal: scoped.signal });
          if (!at?.hit || token.isCancellationRequested || scoped.signal.aborted) return undefined;
          if (rec ? !rec.isCurrent(startVersion) : doc.version !== startVersion) return undefined;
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
          if (rec ? !rec.isCurrent(startVersion) : doc.version !== startVersion) return undefined;
          if (!r.ok)
            return new vscode.Hover(
              new vscode.MarkdownString(`Vern: ${md(r.error.message)}`),
              range,
            );
          const a = r.value;
          const index = deps.grammar(project)?.index;
          const open = `command:${OPEN}?${encodeURIComponent(JSON.stringify([{ word, project }]))}`;
          const hws = index?.ws() ?? [];
          const heads = index ? headwordsOf(a, (id) => index.entry(id), hws) : {};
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
    vscode.workspace.onDidCloseTextDocument((d) => reads.delete(d.uri.toString())),
    vscode.commands.registerCommand(OPEN, showAnalysis),
    vscode.commands.registerCommand(OPEN_DOCUMENT, showDocumentAnalysis),
    vscode.window.onDidChangeTextEditorSelection((e) => follow(e.textEditor)),
    vscode.window.onDidChangeActiveTextEditor((e) => follow(e)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(`vern.${SELECTOR_KEY}`)) registerHover();
    }),
  );

  const reads = new Map<
    string,
    { version: number; file: ReturnType<typeof sourceOf>; extraction: Extraction | null }
  >();
  async function readOnce(
    doc: vscode.TextDocument,
    signal?: AbortSignal,
  ): Promise<Result<{ file: ReturnType<typeof sourceOf>; extraction: Extraction | null }>> {
    const key = doc.uri.toString();
    const hit = reads.get(key);
    if (hit && hit.version === doc.version) return { ok: true, value: hit };
    // The version is the one of the text read: the read yields (#253), and an edit can land meanwhile.
    const version = doc.version;
    const file = sourceOf(doc);
    const got = await extractSource(file, { code, ...(signal ? { signal } : {}) });
    if (!got.ok) return got;
    // An aborted extraction is not kept.
    if (signal?.aborted) return { ok: false, error: { code: "cancelled", message: "cancelled" } };
    // Nor is one of text that has changed since: it is not the document any more.
    if (doc.version === version) reads.set(key, { version, file, extraction: got.value });
    return { ok: true, value: { file, extraction: got.value } };
  }

  async function quietWords(
    doc: vscode.TextDocument,
    signal?: AbortSignal,
    range?: readonly [number, number],
  ): Promise<RoutedWord[]> {
    const key = doc.uri.toString();
    const routing = await wordRouting(true);
    if (!routing) {
      if (!signal?.aborted) failedReads.add(key);
      return [];
    }
    const ready = deps.dictionaryReady ? await deps.dictionaryReady() : false;
    // A long document is read in many windows: its text and extraction are made once per version (#238).
    const once = await readOnce(doc, signal);
    if (!once.ok) {
      if (!signal?.aborted) {
        failedReads.add(key);
        deps.log(`Vern: ${once.error.message}`);
      }
      return [];
    }
    const r = await routedWordsOfText(once.value.file, {
      routing,
      code,
      extraction: once.value.extraction,
      ...(deps.dictionaryTagOf
        ? {
            dictionaries: {
              tagOf: deps.dictionaryTagOf,
              dormant: !ready,
            },
          }
        : {}),
      ...(signal ? { signal } : {}),
      ...(range ? { range } : {}),
    });
    if (!r.ok) {
      if (!signal?.aborted) {
        failedReads.add(key);
        deps.log(`Vern: ${r.error.message}`);
      }
      return [];
    }
    failedReads.delete(key);
    // The batches of one version of a document add up: a later batch with nothing skipped does not hide an earlier one's.
    const before = unroutedReads.get(key);
    const same = before !== undefined && before.version === doc.version && range !== undefined;
    if (r.value.unrouted > 0 || (same && before.skipped))
      unroutedReads.set(key, {
        version: doc.version,
        skipped: true,
        languages: [...new Set([...(same ? before.languages : []), ...r.value.unroutedLanguages])],
        noLanguageWords: (same ? before.noLanguageWords : 0) + r.value.unroutedNoLanguageWords,
      });
    else unroutedReads.delete(key);
    if (!ready) {
      for (const tag of r.value.dictionaryTags ?? []) {
        if (dormantNoted.has(tag)) continue;
        dormantNoted.add(tag);
        deps.log(
          `Vern spell: ${tag} uses a dictionary, but this PanGloss does not advertise dictionary support (needs PanGloss #914); not checked.`,
        );
      }
    }
    return r.value.words;
  }
  const dormantNoted = new Set<string>();
  const failedReads = new Set<string>();
  const unroutedReads = new Map<
    string,
    { version: number; skipped: boolean; languages: readonly string[]; noLanguageWords: number }
  >();

  return {
    isVernDocument: isVernDoc,
    quietWords,
    readFailed: (doc) => failedReads.has(doc.uri.toString()),
    unroutedOf: (doc) => {
      const u = unroutedReads.get(doc.uri.toString());
      return u?.skipped
        ? { languages: u.languages, noLanguageWords: u.noLanguageWords }
        : undefined;
    },
    lastAnalysis: () => last,
    lastSelection: () => controller.state.selection,
    invalidate: () => {
      controller.invalidate();
      getOpenDocs()?.invalidate();
    },
    close: () => {
      followLatest.cancel();
      panel?.dispose();
      last = undefined;
      controller.invalidate();
      getOpenDocs()?.invalidate();
    },
  };
}
