import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import {
  type CatalogProject,
  type ClassChoice,
  emptyWordListsToml,
  fieldWorksWordListDir,
  type PanGlossEngine,
  parseWordListsToml,
  type Result,
  rootsPath,
  routedWordsInExtraction,
  SpellEngine,
  UNCHECKED_NOTE,
  type WordListKind,
  WordListsError,
  type WordListsPatchRequest,
  type WordListsReport,
  type WordRouting,
} from "@vern/engine";
import { isCharacterReference, needsWriter, type WordWriter, wordWriter } from "@vern/extract";
import * as vscode from "vscode";
import { type StemStoreDeps, saveNotice, saveStems, storeTarget } from "../added-stems.ts";
import { loadCodeExtractors } from "../code-extractors.ts";
import { DocumentStatsSync } from "../document-stats-sync.ts";
import type { LanguageHost } from "../language-host.ts";
import type { OpenDocuments } from "../open-documents.ts";
import { prepareDocumentBlocks } from "../open-documents-adapter.ts";
import { watchPangloss } from "../pangloss-folder.ts";
import { refusalLocation } from "../refusal-location.ts";
import {
  DEFAULT_SEVERITY,
  messageOf,
  type SeveritySettings,
  SPELL_CATEGORIES,
  SPELL_SEVERITIES,
  type SpellFinding,
  type SpellSeverity,
} from "../spell-checker.ts";
import {
  type AcceptedShare,
  type AddedStemsPort,
  type OversizeDiagnostic,
  type Place,
  type PreparedSpellDoc,
  SpellController,
  type SpellDoc,
  type SpellOutcome,
  type StemFormUi,
  type StemNote,
  type StemOption,
} from "../spell-controller.ts";
import type { SpellDictionaries } from "../spell-dictionaries.ts";
import {
  changedWords,
  languageOfListFile,
  listedWords,
  samePath,
  WordListStore,
  wordListsFilePath,
} from "../spell-ignore.ts";
import { type ImportedWords, importFieldWorksWords } from "../spell-import.ts";
import { keyboardShower } from "../spell-keyboard.ts";
import { noticeGuessOnce } from "../spell-notices.ts";
import {
  MARKER_WINDOW,
  nextFinding,
  previousFinding,
  type Span,
  windowIndexes,
} from "../spell-window.ts";
import {
  addOtherTitle,
  EDIT_ADDED_TITLE,
  MARKUP_NO_FIX_REASON,
  MARKUP_NO_FIX_TITLE,
  MARKUP_SOME_FIXES_OMITTED_REASON,
  MARKUP_SOME_FIXES_OMITTED_TITLE,
  OPEN_A_FOLDER,
  STILL_LOOKING_TITLE,
  showDetailsTitle,
  wordIsFineNoFolderTitle,
  wordIsFineTitle,
} from "../spell-wording.ts";
import { TypingHoldback } from "../typing-holdback.ts";
import { isListRefusal, type WordListRefusals } from "../word-list-refusals.ts";
import { WorkspaceInputs } from "../workspace-inputs.ts";
import type { AnalysisFeature } from "./analysis.ts";
import type { EditorView } from "./editors.ts";
import type { ShownDocuments } from "./shown-documents.ts";
import type { SpellKeyboardFeature } from "./spell-keyboard.ts";

export interface SpellDeps {
  /** Which documents are shown, and by which text editors (a document in a custom editor has none). */
  shown: Pick<ShownDocuments, "textEditors" | "views" | "editors">;
  analysis(): AnalysisFeature | undefined;
  /** Language per span resolver (from `LanguageHost`). */
  languages: LanguageHost;
  /** Grammar routing catalog and default project. */
  routing(): Promise<{ catalog: readonly CatalogProject[]; defaultProject?: string }>;
  /** A project's engine for work nobody asked for: failures are logged, never shown. */
  quietEngine(project?: string): Promise<PanGlossEngine | undefined>;
  /** A project is open (spell checking waits for one). */
  hasProject(): boolean;
  /** The open project or the engine changed. */
  onEngineChange: vscode.Event<void>;
  /** Language config or project languages changed (clears block memos). */
  onLanguagesChange?: vscode.Event<void>;
  /** Open document records, cached outlines, and the shared slice scheduler. */
  openDocs: OpenDocuments<vscode.TextDocument>;
  log(line: string): void;
  /** Keyboard cost tables for suggestions and the status bar item (features/spell-keyboard.ts). */
  keyboard?: SpellKeyboardFeature;
  /** Which source each language gets, and the dictionaries on disk (features/spell-dictionaries.ts). */
  dictionaries?: SpellDictionaries;
  /** First need of a language's pinned dictionary: offer it (licence first). False when there is nothing to offer. */
  offerDictionary?(tag: string): boolean;
  /** The loaded PanGloss binary takes dictionary packs. */
  dictionaryFlag?(): boolean | Promise<boolean>;
  /** The vernacular writing-system tags of the open projects: the languages FieldWorks' added words are imported for. */
  vernacularLanguages?(): string[];
  /** The open project's default vernacular language: the one a span with no declared language is in. */
  defaultVernacular?(): string | undefined;
  /**
   * The engines running now, each with the vernacular tags of its project. Never starts one: a list change reaches an
   * engine that is up, and an engine that starts later is handed the files when it starts (`wordLists` of the engine
   * session).
   */
  loadedEngines?(): readonly {
    project: string;
    engine: PanGlossEngine;
    vernacular: readonly string[];
  }[];
  /** The pangloss binary (for `import-fieldworks-words`), prepared; undefined when it could not be. */
  panglossBinary?(): Promise<string | undefined>;
  /** Tells the person of a list PanGloss refused. */
  listRefusals?: WordListRefusals;
  /** Shared workspace inputs coordinator (owned by `extension.ts`). */
  inputs?: WorkspaceInputs | undefined;
  /** Where Added stems are kept and how they reach PanGloss; absent: the menu offers no Added stem entries. */
  addedStems?: StemStoreDeps;
}

export interface SpellFeature {
  /** Starts the watchers of the word lists and of deleted files; dispose to stop them. The host calls it once a project is chosen (#482). */
  watchLists(): vscode.Disposable;
  /** Findings of the last run per document uri: all of them, whatever VS Code is given as diagnostics (#283). */
  findings(uri: vscode.Uri): readonly SpellFinding[];
  /** How many findings VS Code holds as diagnostics for the document: all of them up to `MARKER_WINDOW`, else the window around what is shown. */
  markedOf(uri: vscode.Uri): number;
  /** Recheck every open vernacular document now (through the debounce-free runner, so an edit replaces it). */
  refreshAll(): Promise<void>;
  /** Forget what the spell engines and render memos remember when a dictionary, grammar, or language source changed. */
  clearCaches(): void;
  /**
   * Records the list document loaded at grammar start for `path` (or clears it when `document` is undefined on ENOENT)
   * so the one `lastSent` map always holds the latest text sent to PanGloss (#697).
   */
  noteListSent(path: string, document: string | undefined): void;
  /** Clears `lastSent` on grammar reload or close project so removed files are not re-sent as stale diffs (#697). */
  forgetListSent(): void;
  /** A project's spell engine, sharing its refused cost-table keys with the other engines of the project. */
  spellEngine(project: string): Promise<SpellEngine | undefined>;
  /** The words on the word lists of a workspace folder and language, accepted and ignored alike (empty when none or unreadable). */
  ignoredWords(root: string, lang: string | undefined): Promise<ReadonlySet<string>>;
  /** Adds words to the ignored list of a workspace folder and language (the Root finder's Ignore words); false when not written. */
  ignoreWords(root: string, lang: string | undefined, words: readonly string[]): Promise<boolean>;
  /** Adds words to the accepted list of a workspace folder and language (This word is fine); false when not written. */
  addWords(root: string, lang: string | undefined, words: readonly string[]): Promise<boolean>;
  /** A word was added to a word list. */
  onIgnoreChanged: vscode.Event<string>;
  /** The accepted words of each finished check (O30), `undefined` counts when a document has none. */
  onAccepted: vscode.Event<AcceptedShareEvent>;
  /** How the latest run of a document went (#225); undefined before any run or for a document not checked. */
  outcomeOf(uri: vscode.Uri): SpellOutcome | undefined;
  /** Words checked and an estimate of all of them while a document's blocks run (#225). */
  progressOf(uri: vscode.Uri): { done: number; total: number } | undefined;
  /** Languages and unmarked-word counts left unrouted across the document's checked/memoized blocks. */
  unroutedOf(
    doc: vscode.TextDocument,
  ): { languages: readonly string[]; noLanguageWords: number } | undefined;
  /** The latest block read of the document failed. */
  readFailed(doc: vscode.TextDocument): boolean;
  /** Whether the document is in large-file visible-only mode (> 20 MB / > 300k lines). */
  isVisibleOnly(doc: vscode.TextDocument): boolean;
  /** A document's outcome or progress changed (or was forgotten). */
  onOutcome: vscode.Event<string>;
}

export interface AcceptedShareEvent {
  document: vscode.TextDocument;
  share: AcceptedShare | undefined;
}

const SOURCE = "Vern spell";
/** What became of a list handed to the running engines; `unasked`: none answered about it. */
type ListPush = "taken" | "refused" | "unasked";
export const IGNORE_COMMAND = "vern.spell.ignoreWord";
export const SHOW_ANALYSIS_COMMAND = "vern.showAnalysis";
export const ADD_WORD_COMMAND = "vern.spell.addWord";
export const STILL_LOOKING_COMMAND = "vern.spell.stillLooking";
export const IMPORT_WORDS_COMMAND = "vern.spell.importFieldWorksWords";
export const ADD_STEM_COMMAND = "vern.spell.addStem";
export const ADD_STEM_OTHER_COMMAND = "vern.spell.addStemOther";
export const EDIT_ADDED_COMMAND = "vern.spell.editAdded";
export const NEXT_COMMAND = "vern.spell.nextMisspelling";
export const PREVIOUS_COMMAND = "vern.spell.previousMisspelling";
export const CHECK_WHOLE_FILE_COMMAND = "vern.spell.checkWholeFile";
export const CHECK_OVERSIZE_COMMAND = "vern.spell.checkOversizeAnyway";
export const STOP_OVERSIZE_COMMAND = "vern.spell.stopCheckingOversize";

/** How long a scroll must rest before the diagnostics follow it. */
const WINDOW_FOLLOW_MS = 120;

const clamp = (v: number | undefined, lo: number, hi: number, d: number) =>
  Math.min(hi, Math.max(lo, Math.floor(v ?? d)));

const severityOf = (c: vscode.WorkspaceConfiguration): SeveritySettings =>
  Object.fromEntries(
    SPELL_CATEGORIES.map((cat) => {
      const v = c.get<string>(`severity.${cat}`);
      return [cat, SPELL_SEVERITIES.find((s) => s === v) ?? DEFAULT_SEVERITY[cat]];
    }),
  ) as SeveritySettings;

const diagSeverity = (s: SpellSeverity): vscode.DiagnosticSeverity =>
  s === "error"
    ? vscode.DiagnosticSeverity.Error
    : s === "warning"
      ? vscode.DiagnosticSeverity.Warning
      : s === "hint"
        ? vscode.DiagnosticSeverity.Hint
        : vscode.DiagnosticSeverity.Information;

/** What the spell engine is asked for: the correction list length (1..50). */
const suggestSettings = () => {
  const c = vscode.workspace.getConfiguration("vern.spell");
  return {
    maxSuggestions: clamp(c.get<number>("suggest.maxSuggestions"), 1, 50, 10),
  };
};

const settings = () => {
  const c = vscode.workspace.getConfiguration("vern.spell");
  return {
    enabled: c.get<boolean>("enabled") !== false,
    severity: severityOf(c),
    debounceMs: Math.max(0, c.get<number>("debounceMs") ?? 500),
  };
};

function mergeSpans(spans: readonly Span[]): Span[] {
  const out: [number, number][] = [];
  for (const [a, b] of [...spans].filter(([x, y]) => y > x).sort((p, q) => p[0] - q[0])) {
    const prev = out[out.length - 1];
    if (prev && a <= prev[1]) prev[1] = Math.max(prev[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** What the editors showing `doc` can see right now, without a margin; the whole document when none does. */
function viewOffsets(
  doc: vscode.TextDocument,
  shown: Pick<ShownDocuments, "views">,
  length: number,
): Span[] {
  const editors = shown.views(doc);
  if (editors.length === 0) return [[0, length]];
  return mergeSpans(
    editors.flatMap((e) =>
      e.visibleRanges.map((r): Span => [doc.offsetAt(r.start), doc.offsetAt(r.end)]),
    ),
  );
}

const rawDocs = new WeakMap<object, vscode.TextDocument>();
const asDoc = (d: vscode.TextDocument): vscode.TextDocument & SpellDoc => {
  const wrapped = Object.create(d, {
    key: { get: () => d.uri.toString() },
  }) as vscode.TextDocument & SpellDoc;
  rawDocs.set(wrapped, rawDocs.get(d) ?? d);
  return wrapped;
};
const rawDoc = (d: vscode.TextDocument): vscode.TextDocument => rawDocs.get(d) ?? d;

/**
 * Squiggles on vernacular words PanGloss does not accept (`check`), quick fixes (`suggest`),
 * draw-time severity filtering, typing hold-back (Q14a), and large-file /
 * oversize-block degradation. Block-based reading & memo logic lives in `SpellController`. The workspace's
 * `.pangloss/word-lists.<language>.toml` files are PanGloss's to apply: this keeps them, sends them to the engines
 * (`wordLists`) and lets the new `inputsStamp` recheck.
 */
export function register(context: vscode.ExtensionContext, deps: SpellDeps): SpellFeature {
  const code = loadCodeExtractors(context.extensionPath);
  const collection = vscode.languages.createDiagnosticCollection("vern-spell");
  const spellEngines = new Map<
    string,
    { engine: PanGlossEngine; maxSuggestions: number; spell: SpellEngine }
  >();
  const docs = new Map<string, vscode.TextDocument>();
  const deleted = new Set<string>();
  const published = new Set<string>();
  const holdback = new TypingHoldback();
  const docStats = new DocumentStatsSync();
  const marked = new Map<
    string,
    {
      doc: vscode.TextDocument;
      docLength: number;
      findings: readonly SpellFinding[];
      oversize: readonly OversizeDiagnostic[];
      indexes: number[];
      markedCount: number;
      hadHeld: boolean;
      version: number;
    }
  >();
  const follow = new Map<string, ReturnType<typeof setTimeout>>();

  const markType = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor("editor.findMatchHighlightBackground"),
    border: "1px solid",
    borderColor: new vscode.ThemeColor("editorWarning.foreground"),
    borderRadius: "2px",
  });
  context.subscriptions.push(markType);
  const outlined = new Set<string>();
  const paintMarks = (doc: vscode.TextDocument, findings: readonly SpellFinding[]): void => {
    const key = doc.uri.toString();
    if (!outlined.has(key) && !findings.some((f) => f.marks?.length)) return;
    const ranges = findings.flatMap((f) =>
      (f.marks ?? []).flatMap((m) => {
        const r = new vscode.Range(doc.positionAt(m.start), doc.positionAt(m.end));
        const there = doc.getText(r);
        return there === m.letter || (m.coded && isCharacterReference(there)) ? [r] : [];
      }),
    );
    if (ranges.length > 0) outlined.add(key);
    else outlined.delete(key);
    for (const e of vscode.window.visibleTextEditors)
      if (e.document.uri.toString() === key) e.setDecorations(markType, ranges);
    deps.shown.editors.setLiveDecorations(
      doc.uri,
      "vern.marks",
      ranges.map((range) => ({ range, style: "box", color: "editorWarning.foreground" })),
    );
  };

  const patchWordLists = async (
    request: WordListsPatchRequest,
  ): Promise<Result<WordListsReport>> => {
    const candidates = (deps.loadedEngines?.() ?? []).filter((e) => e.engine.patchWordLists);
    const engine =
      candidates.find((e) => e.engine.state.kind === "ready")?.engine ??
      candidates.find((e) => e.engine.state.kind === "loading")?.engine ??
      (await deps.quietEngine());
    if (!engine) {
      return {
        ok: false,
        error: {
          code: "unavailable",
          message: "No PanGloss engine is available to edit the word list. Open a project first.",
        },
      };
    }
    if (!engine.patchWordLists) {
      return {
        ok: false,
        error: {
          code: "unsupported_op",
          message: "This PanGloss cannot edit word lists; update PanGloss.",
        },
      };
    }
    return engine.patchWordLists(request);
  };
  const store = new WordListStore(patchWordLists);
  /**
   * The folder the word lists live in: the first workspace folder, as Added stems do, because PanGloss holds one list
   * per language for a project, not one per folder.
   */
  const listsRoot = (): string | undefined => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  /**
   * The tag a list is kept under: a span with no declared language is in the open project's default vernacular
   * language, the only tag `wordLists` takes for it (`default` is no language a project holds).
   */
  const listTag = (lang: string | undefined): string | undefined =>
    lang ?? deps.defaultVernacular?.();

  const ignoreChanged = new vscode.EventEmitter<string>();
  context.subscriptions.push(ignoreChanged);
  const acceptedShares = new vscode.EventEmitter<AcceptedShareEvent>();
  context.subscriptions.push(acceptedShares);
  const outcomes = new vscode.EventEmitter<string>();
  context.subscriptions.push(outcomes);

  const showKeyboard = keyboardShower(
    { show: (lang, engine) => deps.keyboard?.show(lang, engine) },
    (project) => deps.quietEngine(project),
  );

  async function spellEngine(project: string): Promise<SpellEngine | undefined> {
    const engine = await deps.quietEngine(project);
    if (!engine) {
      spellEngines.delete(project);
      return undefined;
    }
    const { maxSuggestions } = suggestSettings();
    const cached = spellEngines.get(project);
    if (cached && cached.engine === engine && cached.maxSuggestions === maxSuggestions) {
      return cached.spell;
    }
    const spell = new SpellEngine(engine, {
      maxSuggestions,
      costTable: (lang) => deps.keyboard?.costTable(engine, lang),
      onDocumentUnknown: (documentId) => docStats.forgetDocumentId(engine, documentId),
    });
    spellEngines.set(project, { engine, maxSuggestions, spell });
    return spell;
  }

  /**
   * The words each running serve holds on the lists of a language of the lists folder. A serve that refused the
   * file as it is and holds no earlier text holds none; one that has not said yet is left out.
   */
  async function heldWords(root: string, tag: string | undefined): Promise<Set<string>[]> {
    const home = listsRoot();
    if (!tag || !home || samePath(root) !== samePath(home)) return [];
    const path = wordListsFilePath(root, tag);
    const text = deps.listRefusals ? await store.readRaw(root, tag) : undefined;
    return (deps.loadedEngines?.() ?? []).flatMap((e) => {
      const held = e.engine.acceptedWordList?.(tag);
      if (held !== undefined) return [listedWords(parseWordListsToml(held))];
      return deps.listRefusals?.holds(path, text, e.project) ? [new Set<string>()] : [];
    });
  }

  async function ignoredWords(root: string, lang: string | undefined) {
    try {
      // What a running PanGloss took stays in force while it refuses a later text of the file, so that is what is
      // read. A serve started since has no such list, and a refused file's words are then not in force.
      const tag = listTag(lang);
      const [first, ...rest] = await heldWords(root, tag);
      // Two grammars can hold different texts: a word counts only when both still list it.
      if (first) return new Set([...first].filter((w) => rest.every((held) => held.has(w))));
      if (deps.listRefusals?.holds(wordListsFilePath(root, tag), await store.readRaw(root, tag)))
        return new Set<string>();
      return await store.listed(root, tag);
    } catch (e) {
      deps.log(
        `Vern spell: could not read the word lists of ${lang ?? "the session language"}: ${(e as Error).message}`,
      );
      return new Set<string>();
    }
  }

  const stores = deps.addedStems;
  const addedStems: AddedStemsPort | undefined = stores && {
    async add(project, item) {
      const saved = await saveStems(
        {
          engineFor: stores.engineFor,
          store: (p) => storeTarget(stores, p),
        },
        project,
        [item],
      );
      if (!saved.ok) return saved;
      controller.invalidateProject(project);
      void refreshAll();
      const notice = saveNotice(saved.value.applied, saved.value.fingerprint);
      if (notice) deps.log(`Vern spell: ${notice}`);
      return {
        ok: true,
        value: { added: saved.value.written.added.length > 0, ...(notice ? { notice } : {}) },
      };
    },
    async edit(project) {
      const target = storeTarget(stores, project);
      const path = target.ok ? rootsPath(target.value.workspaceDir, target.value.lang) : target;
      if (!path.ok || !existsSync(path.value)) return false;
      await vscode.window.showTextDocument(vscode.Uri.file(path.value));
      return true;
    },
  };

  function clearMarked(key: string, doc?: vscode.TextDocument): void {
    const m = marked.get(key);
    const d = doc ?? m?.doc ?? docs.get(key);
    marked.delete(key);
    published.delete(key);
    if (d) {
      collection.delete(d.uri);
      paintMarks(d, []);
    } else {
      const uri = vscode.Uri.parse(key);
      collection.delete(uri);
      outlined.delete(key);
      deps.shown.editors.setLiveDecorations(uri, "vern.marks", []);
    }
  }

  function toDiagnostics(
    doc: vscode.TextDocument,
    drawn: readonly SpellFinding[],
    oversize: readonly OversizeDiagnostic[],
    severity: SeveritySettings,
  ): vscode.Diagnostic[] {
    return [
      ...drawn.map((f) => {
        const d = new vscode.Diagnostic(
          new vscode.Range(doc.positionAt(f.start), doc.positionAt(f.end)),
          messageOf(f),
          diagSeverity(severity[f.category]),
        );
        d.source = SOURCE;
        d.code = f.category;
        return d;
      }),
      ...oversize.map((o) => {
        const d = new vscode.Diagnostic(
          new vscode.Range(doc.positionAt(o.start), doc.positionAt(o.end)),
          o.message,
          vscode.DiagnosticSeverity.Information,
        );
        d.source = SOURCE;
        d.code = o.code;
        return d;
      }),
    ];
  }

  /**
   * Gives VS Code the diagnostics for a document, filtering out any finding currently under typing hold-back
   * and capping diagnostics under `MARKER_WINDOW` (#283).
   */
  function showWindow(key: string, force = false): void {
    const m = marked.get(key);
    if (!m) return;
    const stale = m.doc.version !== m.version;
    const held = holdback.heldOf(key);
    if (stale) {
      if (!held && !force) return;
      // Only omit the actively-edited word while waiting for the recheck, without re-windowing stale offsets.
      const drawn = m.indexes
        .map((i) => m.findings[i] as SpellFinding)
        .filter((f) => !holdback.isHeld(key, f, true));
      paintMarks(m.doc, drawn);
      collection.set(m.doc.uri, toDiagnostics(m.doc, drawn, m.oversize, settings().severity));
      m.hadHeld = held !== undefined;
      m.markedCount = drawn.length;
      return;
    }

    const limit = Math.max(0, MARKER_WINDOW - m.oversize.length);
    // Window over all m.findings so m.indexes aligns with m.findings across stale hold-back redraws.
    const indexes = windowIndexes(m.findings, viewOffsets(m.doc, deps.shown, m.docLength), limit);
    const hasHeld = held !== undefined;
    const same =
      !force &&
      !hasHeld &&
      !m.hadHeld &&
      indexes.length === m.indexes.length &&
      indexes.every((v, i) => v === m.indexes[i]);
    const windowFindings = indexes.map((i) => m.findings[i] as SpellFinding);
    const drawn = hasHeld
      ? windowFindings.filter((f) => !holdback.isHeld(key, f, false))
      : windowFindings;
    paintMarks(m.doc, drawn);
    if (same) return;
    m.indexes = indexes;
    m.hadHeld = hasHeld;
    m.markedCount = drawn.length;
    collection.set(m.doc.uri, toDiagnostics(m.doc, drawn, m.oversize, settings().severity));
  }

  /** A scroll or a new editor moved what is shown: the window follows once it rests. */
  function followView(doc: vscode.TextDocument): void {
    const key = doc.uri.toString();
    if (!marked.has(key) || follow.has(key)) return;
    follow.set(
      key,
      setTimeout(() => {
        follow.delete(key);
        showWindow(key);
      }, WINDOW_FOLLOW_MS),
    );
  }

  async function prepareDocument(
    doc: vscode.TextDocument & SpellDoc,
    signal: AbortSignal,
  ): Promise<PreparedSpellDoc | { failed: true } | undefined> {
    if (!deps.hasProject() || signal.aborted) return undefined;

    let sourcesResolver: Awaited<ReturnType<LanguageHost["sourcesResolver"]>>;
    try {
      sourcesResolver = await deps.languages.sourcesResolver();
    } catch (e) {
      if (!signal.aborted)
        deps.log(
          `Vern: cannot read the language settings: ${e instanceof Error ? e.message : String(e)}`,
        );
      return { failed: true };
    }
    if (!deps.hasProject() || signal.aborted || doc.isClosed) return undefined;

    const { catalog, defaultProject } = await deps.routing();
    if (!deps.hasProject() || signal.aborted || doc.isClosed) return undefined;

    const prepared = await prepareDocumentBlocks(deps.openDocs, rawDoc(doc), code, { signal });
    if (!prepared || !deps.hasProject()) return undefined;
    const isCurrent = (extra?: AbortSignal) => deps.hasProject() && prepared.isCurrent(extra);
    if (!isCurrent()) return undefined;

    const ready = deps.dictionaryFlag ? await deps.dictionaryFlag() : false;
    if (!isCurrent()) return undefined;

    const routing: WordRouting = {
      catalog,
      ...(defaultProject ? { defaultProject } : {}),
      ...(sourcesResolver
        ? { sources: (f) => sourcesResolver({ path: f.path, text: f.text }) }
        : {}),
      async segmenterOf(project) {
        const engine = await deps.quietEngine(project);
        return engine
          ? { ok: true, value: engine }
          : {
              ok: false,
              error: {
                code: "no_project",
                message: `the engine for ${project} is not available`,
              },
            };
      },
    };

    const sourcesCfg = vscode.workspace.getConfiguration("vern.spell").get("sources");
    const routingKey = JSON.stringify({
      catalog: catalog.map((c) => [c.project, c.vernacular]),
      defaultProject: defaultProject ?? null,
      ready,
      hasSources: sourcesResolver !== undefined,
      sourcesCfg: sourcesCfg ?? null,
    });

    const editors = deps.shown.views(doc);
    const activeEditor = activeViewOf(doc);
    const caretBlocks = prepared.caretBlocks(activeEditor);
    const visibleBlocks = editors.length > 0 ? prepared.visibleBlocks(editors) : [];

    const m = marked.get(doc.key);
    if (m) m.docLength = prepared.source.length;

    return {
      source: prepared.source,
      outline: prepared.outline,
      headText: prepared.headText,
      routingKey,
      caretBlocks,
      visibleBlocks,
      hasEditors: editors.length > 0,
      isActive: activeEditor !== undefined,
      async readBlockWords(idx, checkAnyway, blockSignal, priority) {
        const reading = await prepared.readBlock(idx, {
          signal: blockSignal,
          checkAnyway,
          ...(priority ? { priority } : {}),
        });
        if (!reading || blockSignal.aborted || !isCurrent()) return undefined;
        if (reading.skipped) {
          const d = reading.diagnostics[0];
          const block = prepared.outline.blocks[idx];
          return {
            ok: true,
            value: {
              skipped: reading.skipped,
              diagnostic: {
                code: d?.code ?? "blocks.too-long",
                message: d?.message ?? "This part is too long to check.",
                start: d?.raw[0] ?? block?.start ?? 0,
                end: d?.raw[1] ?? block?.end ?? 0,
              },
            },
          };
        }
        const r = await routedWordsInExtraction(
          reading,
          { path: doc.uri.fsPath, headText: prepared.headText, languageId: doc.languageId },
          {
            routing,
            ...(deps.dictionaries
              ? {
                  dictionaries: {
                    tagOf: (ls) => deps.dictionaries?.tagOf(ls),
                    dormant: !ready,
                  },
                }
              : {}),
            signal: blockSignal,
          },
        );
        if (!r.ok) return r;
        return {
          ok: true,
          value: {
            words: r.value.words,
            unrouted: {
              unrouted: r.value.unrouted,
              unroutedLanguages: r.value.unroutedLanguages,
              noLanguageWords: r.value.unroutedNoLanguageWords,
              dictionaryTags: r.value.dictionaryTags ?? [],
            },
          },
        };
      },
    };
  }

  /** The active editor when it shows `doc`: by uri, for `doc` is `asDoc`'s wrapper and never the editor's own object. */
  const activeViewOf = (doc: SpellDoc): EditorView | undefined => {
    const view = deps.shown.editors.active();
    return view?.document.uri.toString() === doc.key ? view : undefined;
  };

  const controller = new SpellController<vscode.TextDocument & SpellDoc>({
    settings,
    scheduler: deps.openDocs.scheduler,
    ...(addedStems ? { addedStems } : {}),
    ...(deps.dictionaries
      ? {
          sourceOf: (_project: string, lang: string | undefined, hasGrammar: boolean) =>
            deps.dictionaries?.sourceOf(lang, hasGrammar) ?? "grammar",
        }
      : {}),
    ...(deps.offerDictionary ? { offerDictionary: deps.offerDictionary } : {}),
    ...(deps.dictionaryFlag ? { dictionaryFlag: deps.dictionaryFlag } : {}),
    guessing: () =>
      vscode.workspace.getConfiguration("vern").get<boolean>("pangloss.guess") === true,
    suggestRefused: (message) => {
      void vscode.window.showWarningMessage(message);
    },
    banner: (message) => {
      deps.log(message);
      void noticeGuessOnce(context.workspaceState, () => {
        void vscode.window
          .showInformationMessage(
            "Vern: this project guesses roots, so spell checking accepts words PanGloss can guess a root for.",
            "Open setting",
          )
          .then((pick) =>
            pick
              ? vscode.commands.executeCommand(
                  "workbench.action.openSettings",
                  "vern.pangloss.guess",
                )
              : undefined,
          );
      });
    },
    eligible: (doc) =>
      deps.hasProject() &&
      (doc.uri.scheme === "file" || doc.uri.scheme === "untitled") &&
      deps.analysis()?.isVernDocument(doc) === true,
    prepare: prepareDocument,
    activeKey: () => deps.shown.editors.active()?.document.uri.toString(),
    isVisible: (doc) => deps.shown.views(doc).length > 0,
    spellOf: spellEngine,
    syncDocument: async (project, doc, signal) => {
      const engine = await deps.quietEngine(project);
      if (!engine || signal.aborted) return undefined;
      const raw = rawDoc(doc);
      if (!raw || raw.isClosed) return undefined;
      return docStats.ensureSynced(
        engine,
        doc.key,
        raw.version,
        () => (raw.isClosed ? undefined : raw.getText()),
        signal,
      );
    },
    publish: (doc, findings, oversize = []) => {
      published.add(doc.key);
      const named = findings.find((f) => f.lang);
      showKeyboard(named?.lang ? { lang: named.lang, project: named.project } : undefined);
      const raw = rawDoc(doc);
      if (raw.isClosed) return;
      const len = deps.openDocs.of(raw)?.source().length ?? marked.get(doc.key)?.docLength ?? 0;
      marked.set(doc.key, {
        doc,
        docLength: len,
        findings,
        oversize,
        indexes: [],
        markedCount: 0,
        hadHeld: false,
        version: doc.version,
      });
      showWindow(doc.key, true);
    },
    settled: (doc) => {
      const m = marked.get(doc.key);
      if (m && m.doc.version !== m.version) {
        clearMarked(doc.key, doc);
      }
    },
    clear: (doc) => {
      clearMarked(doc.key, doc);
    },
    onLargeFile: (doc) => {
      void vscode.window
        .showInformationMessage(
          "Vern: this file is very large, so spell checking checks only the lines you can see.",
          "Check the whole file anyway",
        )
        .then((pick) => {
          if (pick === "Check the whole file anyway") {
            controller.setCheckWholeAnyway(doc);
          }
        });
    },
    accepted: (document, share) => acceptedShares.fire({ document, share }),
    outcomeChanged: (key) => outcomes.fire(key),
    log: deps.log,
  });

  const track = (d: vscode.TextDocument) => {
    docs.set(d.uri.toString(), d);
    return asDoc(d);
  };
  const scheduleDoc = (d: vscode.TextDocument, delay?: number, isEdit = false) =>
    controller.schedule(track(d), delay, isEdit);

  const openEligibleDocs = () =>
    [...vscode.workspace.textDocuments]
      .filter((d) => !d.isClosed && !deleted.has(d.uri.toString()))
      .map(track);

  async function refreshAll(): Promise<void> {
    if (!deps.hasProject()) {
      holdback.clear();
      spellEngines.clear();
      docStats.closeAll();
      controller.clearMemos();
      for (const k of [...docs.keys(), ...published]) {
        controller.forget(k);
        clearMarked(k);
      }
      docs.clear();
      return;
    }
    controller.refresh(openEligibleDocs());
  }

  /** The disabled line that says why a word whose file text is not the word has no fix. */
  function noFixAction(d: vscode.Diagnostic): vscode.CodeAction {
    const why = new vscode.CodeAction(MARKUP_NO_FIX_TITLE, vscode.CodeActionKind.QuickFix);
    why.diagnostics = [d];
    why.disabled = { reason: MARKUP_NO_FIX_REASON };
    return why;
  }

  /** The disabled line that says why some suggestions were left out beside markup or a coded letter (#693). */
  function partialFixNoteAction(d: vscode.Diagnostic): vscode.CodeAction {
    const why = new vscode.CodeAction(
      MARKUP_SOME_FIXES_OMITTED_TITLE,
      vscode.CodeActionKind.QuickFix,
    );
    why.diagnostics = [d];
    why.disabled = { reason: MARKUP_SOME_FIXES_OMITTED_REASON };
    return why;
  }

  /**
   * A word with markup inside it (#472): the file's text is not the word, so a replacement would delete the markup or
   * a note. "This word is fine" and the details change no text and are offered; the menu says why there is no fix.
   */
  function markupActions(
    doc: vscode.TextDocument,
    d: vscode.Diagnostic,
    root: string | undefined,
  ): vscode.CodeAction[] {
    const start = doc.offsetAt(d.range.start);
    const f = controller.findingAt(asDoc(doc), start, doc.offsetAt(d.range.end));
    if (!f || doc.getText(d.range) === f.word) return [];
    const fine = new vscode.CodeAction(
      root
        ? wordIsFineTitle(
            f.word,
            vscode.workspace.asRelativePath(wordListsFilePath(root, listTag(f.lang))),
          )
        : wordIsFineNoFolderTitle(f.word),
      vscode.CodeActionKind.QuickFix,
    );
    fine.diagnostics = [d];
    fine.command = {
      command: ADD_WORD_COMMAND,
      title: "This word is fine",
      arguments: [doc.uri, f.lang, f.word],
    };
    const show = new vscode.CodeAction(showDetailsTitle(f.word), vscode.CodeActionKind.QuickFix);
    show.diagnostics = [d];
    show.command = {
      command: SHOW_ANALYSIS_COMMAND,
      title: "Show analysis",
      arguments: [{ word: f.word, project: f.project }],
    };
    return [noFixAction(d), fine, show];
  }

  /** Writes over words that are not their file text (#685, #686), from the outline the last check kept: no scan of the file for a menu. */
  const writerFor = (doc: vscode.TextDocument): WordWriter | undefined => {
    const raw = rawDoc(doc);
    if (raw.isClosed) return undefined;
    const outline = controller.outlineOf(asDoc(doc));
    const source = deps.openDocs.of(raw)?.source();
    return outline && source && wordWriter(source, outline);
  };

  const provider: vscode.CodeActionProvider = {
    async provideCodeActions(doc, at, ctx, token) {
      const abort = new AbortController();
      token.onCancellationRequested(() => abort.abort());
      const actions: vscode.CodeAction[] = [];
      const wants = (k: vscode.CodeActionKind) => !ctx.only || ctx.only.contains(k);
      const root = listsRoot();
      if (wants(vscode.CodeActionKind.QuickFix)) {
        for (const d of ctx.diagnostics.filter((x) => x.source === SOURCE)) {
          if (typeof d.code === "string" && d.code.startsWith("blocks.")) {
            const a = new vscode.CodeAction("Check anyway", vscode.CodeActionKind.QuickFix);
            a.diagnostics = [d];
            // The part itself, not its offsets: text may arrive above between the menu and the click.
            const [start, end] = [doc.offsetAt(d.range.start), doc.offsetAt(d.range.end)];
            const part = controller.longPartAt(doc.uri.toString(), start, end) ?? { start, end };
            a.command = {
              command: CHECK_OVERSIZE_COMMAND,
              title: "Check anyway",
              arguments: [doc.uri, part],
            };
            actions.push(a);
            continue;
          }
          const range = [doc.offsetAt(d.range.start), doc.offsetAt(d.range.end)] as const;
          const shown = doc.getText(d.range);
          const found = controller.findingAt(asDoc(doc), range[0], range[1]);
          // A word with a code, bold or italic inside reads as the finding's word; one with a link inside does not.
          let word = shown;
          let writer: WordWriter | undefined;
          if (found && shown !== found.word && needsWriter(shown)) {
            writer = writerFor(doc);
            if (writer?.holds(range, found.word)) word = found.word;
          }
          const r = await controller.fixesFor(asDoc(doc), range[0], word, abort.signal);
          if (!r) {
            actions.push(...markupActions(doc, d, root));
            continue;
          }
          let offered = 0;
          let dropped = 0;
          for (const fix of r.fixes) {
            const to =
              word === shown ? fix.replacement : writer?.write(range, word, fix.replacement);
            if (to === undefined) {
              dropped++;
              continue;
            }
            offered++;
            const a = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
            a.diagnostics = [d];
            a.edit = new vscode.WorkspaceEdit();
            a.edit.replace(doc.uri, d.range, to);
            actions.push(a);
          }
          if (offered === 0 && dropped > 0) actions.push(noFixAction(d));
          else if (offered > 0 && dropped > 0) actions.push(partialFixNoteAction(d));
          if (r.stillLooking) {
            const a = new vscode.CodeAction(STILL_LOOKING_TITLE, vscode.CodeActionKind.QuickFix);
            a.diagnostics = [d];
            a.command = {
              command: STILL_LOOKING_COMMAND,
              title: "Still looking",
              arguments: [doc.uri, range[0], word],
            };
            actions.push(a);
          }
          const fine = new vscode.CodeAction(
            root
              ? wordIsFineTitle(
                  r.finding.word,
                  vscode.workspace.asRelativePath(wordListsFilePath(root, listTag(r.finding.lang))),
                )
              : wordIsFineNoFolderTitle(r.finding.word),
            vscode.CodeActionKind.QuickFix,
          );
          fine.diagnostics = [d];
          fine.command = {
            command: ADD_WORD_COMMAND,
            title: "This word is fine",
            arguments: [doc.uri, r.finding.lang, r.finding.word],
          };
          actions.push(fine);
          for (const o of r.stems) {
            const a = new vscode.CodeAction(o.title, vscode.CodeActionKind.QuickFix);
            a.diagnostics = [d];
            a.command = {
              command: ADD_STEM_COMMAND,
              title: "Add stem",
              arguments: [r.finding.project, o],
            };
            actions.push(a);
          }
          if (r.other) {
            const a = new vscode.CodeAction(
              addOtherTitle(r.finding.word),
              vscode.CodeActionKind.QuickFix,
            );
            a.diagnostics = [d];
            a.command = {
              command: ADD_STEM_OTHER_COMMAND,
              title: "Add stem: other",
              arguments: [r.finding.project, r.finding.word],
            };
            actions.push(a);
          }
          if (r.edit) {
            const a = new vscode.CodeAction(EDIT_ADDED_TITLE, vscode.CodeActionKind.QuickFix);
            a.diagnostics = [d];
            a.command = {
              command: EDIT_ADDED_COMMAND,
              title: "Edit added words",
              arguments: [r.finding.project],
            };
            actions.push(a);
          }
          const show = new vscode.CodeAction(
            showDetailsTitle(r.finding.word),
            vscode.CodeActionKind.QuickFix,
          );
          show.diagnostics = [d];
          show.command = {
            command: SHOW_ANALYSIS_COMMAND,
            title: "Show analysis",
            arguments: [{ word: r.finding.word, project: r.finding.project }],
          };
          actions.push(show);
        }
        // Last, so a word's own fixes stay first. A checked part has no notice to hang it on.
        const key = doc.uri.toString();
        if (controller.hasChosenParts(key)) {
          const choices = controller.choicesAt(key, doc.offsetAt(at.start), doc.offsetAt(at.end));
          if (choices.length > 0) {
            const title = "Stop checking this part";
            const a = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
            a.command = {
              command: STOP_OVERSIZE_COMMAND,
              title,
              arguments: [doc.uri, choices],
            };
            actions.push(a);
          }
        }
      }
      const all = controller.scriptFixes(asDoc(doc));
      if (all.length > 0 && wants(vscode.CodeActionKind.SourceFixAll)) {
        const a = new vscode.CodeAction(
          "Fix all wrong-script letters",
          vscode.CodeActionKind.SourceFixAll,
        );
        a.edit = new vscode.WorkspaceEdit();
        const at = (f: { start: number; end: number }) =>
          new vscode.Range(doc.positionAt(f.start), doc.positionAt(f.end));
        let writer: WordWriter | undefined;
        for (const f of all) {
          const range = at(f);
          const shown = doc.getText(range);
          let to: string | undefined;
          if (shown === f.word) to = f.replacement;
          else if (needsWriter(shown)) {
            writer ??= writerFor(doc);
            to = writer?.write([f.start, f.end], f.word, f.replacement);
          }
          if (to !== undefined) a.edit.replace(doc.uri, range, to);
        }
        actions.push(a);
      }
      return actions;
    },
  };

  /** Shared workspace inputs coordinator: tracks last-sent texts across `word-lists`, `roots`, and `text-policy`. */
  const inputs = deps.inputs ?? new WorkspaceInputs();

  /** The text PanGloss should hold for a list: the file as it is (comments and all), or an empty document when there is no file. */
  const listsDocument = async (root: string, tag: string): Promise<string> =>
    (await store.readRaw(root, tag)) ?? emptyWordListsToml(tag);

  /**
   * Sends a language's lists to every engine that is up or starting and holds the language (`wordLists`), side by side.
   * A new `inputsStamp` then drops that project's memo and checks again with PanGloss's verdict cache warm, visible
   * blocks first and the old marks on screen until the new answers arrive. Never starts an engine: one that starts
   * later is handed the files then. Only ready engines are waited for, so nothing a person does waits for a grammar to
   * load; one still loading may have read an older text, so it is sent this one and its answer is recorded when it
   * comes. A refusal (a language the project does not hold, a document PanGloss will not read) is logged and skipped.
   */
  async function pushLists(
    root: string,
    tag: string | undefined,
    /** The person just changed the list: tell them of a refusal even if it was told before. */
    asked = false,
    /** The words the change moved, told again when a loading engine answers. */
    moved: readonly string[] = [],
  ): Promise<ListPush> {
    if (!tag) return "unasked";
    const wanted = tag.toLowerCase();
    let document: string;
    try {
      document = await listsDocument(root, tag);
    } catch (e) {
      deps.log(`Vern spell: could not read the ${tag} word lists: ${(e as Error).message}`);
      return "unasked";
    }
    const path = wordListsFilePath(root, tag);
    // Listed after the file is read, and sent with no wait between, so that none can be stopped in between and
    // started again by the send.
    const up = (deps.loadedEngines?.() ?? []).filter((e) =>
      e.vernacular.some((v) => v.toLowerCase() === wanted),
    );
    deps.listRefusals?.settle(
      path,
      document,
      up.map((e) => e.project),
    );
    inputs.noteListSent(path, document);
    const current = () => inputs.isCurrent("word-lists", path, document, true);
    let told = false;
    const send = async ({ project, engine }: (typeof up)[number]): Promise<ListPush> => {
      const failed = (message: string, reason?: string) =>
        deps.log(
          `Vern spell: PanGloss did not take the ${tag} word lists for ${project}${reason ? ` (${reason})` : ""}: ${message}`,
        );
      try {
        const r = await engine.wordLists?.({ document });
        if (!r) return "unasked";
        if (r.ok) {
          if (current()) deps.listRefusals?.taken(path, project);
          return "taken";
        }
        failed(r.error.message, r.error.reason);
        if (!isListRefusal(r.error.code)) return "unasked";
        if (current()) {
          // `asked` once: two grammars refusing one save is one warning.
          deps.listRefusals?.refused(
            path,
            project,
            document,
            r.error.message,
            asked && !told,
            refusalLocation(r.error),
          );
          told = true;
        }
        return "refused";
      } catch (e) {
        failed((e as Error).message);
        return "unasked";
      }
    };
    // Read before anything is sent: what counted as ignored while a grammar was still loading.
    const counted = up.some((e) => e.engine.state.kind === "loading")
      ? ignoredWords(root, tag)
      : undefined;
    // One warning for the text, naming every ready grammar that refused it (#606).
    const warn = deps.listRefusals?.hold(path);
    const answers = await inputs
      .pushReady(up, send, async (answer) => {
        if (answer === "unasked" || !current() || !counted) return;
        const before = await counted;
        const after = await ignoredWords(root, tag);
        for (const word of new Set([...moved, ...differing(before, after)]))
          ignoreChanged.fire(word);
      })
      .finally(() => warn?.());
    if (answers.includes("refused")) return "refused";
    return answers.length === 0 || answers.includes("unasked") ? "unasked" : "taken";
  }

  /** The words in one set and not in the other. */
  const differing = (a: ReadonlySet<string>, b: ReadonlySet<string>): string[] =>
    [...a, ...b].filter((w) => a.has(w) !== b.has(w)).map((w) => w.normalize("NFC"));

  /** Puts words on one list of a language in the lists folder, then hands the file to PanGloss. False when it could not be written. */
  async function addToList(
    root: string,
    lang: string | undefined,
    kind: WordListKind,
    words: readonly string[],
  ): Promise<boolean> {
    const tag = listTag(lang);
    // Captured before `store.addAll` refreshes the cache so pulled words already on disk are still reported (#697).
    const before = await store.load(root, tag).catch(() => undefined);
    try {
      await store.addAll(root, tag, kind, words);
    } catch (e) {
      const message = (e as Error).message;
      deps.log(`Vern spell: could not write the word list: ${message}`);
      const fix = e instanceof WordListsError ? ". Fix that file, then try again." : "";
      const named = words.slice(0, 3).map((w) => `"${w}"`);
      const more = words.length > named.length ? ` and ${words.length - named.length} more` : "";
      const verb = kind === "ignored" ? "ignore" : "add";
      void vscode.window.showWarningMessage(
        `Vern: could not ${verb} ${named.join(", ")}${more}${verb === "add" ? " to" : " in"} .pangloss/word-lists.${tag ?? "default"}.toml: ${message}${fix}`,
      );
      return false;
    }
    const after = await store.load(root, tag).catch(() => undefined);
    const changed = [...new Set([...words, ...changedWords(before, after)])];
    // Written: a list PanGloss then refuses is said by `pushLists`, and the word is still in the file.
    if ((await pushLists(root, tag, true, changed)) === "refused") return true;
    for (const word of changed) ignoreChanged.fire(word);
    return true;
  }

  /** Adds words to the ignored list of a folder and language: not flagged, and not offered or counted as known. */
  const ignoreWords = (root: string, lang: string | undefined, words: readonly string[]) =>
    addToList(root, lang, "ignored", words);

  /** Adds words to the accepted list of a folder and language: not flagged, and counted as known. */
  const addWords = (root: string, lang: string | undefined, words: readonly string[]) =>
    addToList(root, lang, "accepted", words);

  const ignoreWord = async (
    _uri: vscode.Uri,
    lang: string | undefined,
    word: string,
  ): Promise<boolean> => {
    const root = listsRoot();
    if (!root) return false;
    return ignoreWords(root, lang, [word]);
  };

  const addWord = async (
    _uri: vscode.Uri,
    lang: string | undefined,
    word: string,
  ): Promise<boolean> => {
    const root = listsRoot();
    if (!root) {
      const open = "Open Folder";
      const pick = await vscode.window.showWarningMessage(`Vern: ${OPEN_A_FOLDER}`, open);
      if (pick === open) await vscode.commands.executeCommand("workbench.action.files.openFolder");
      return false;
    }
    return addToList(root, lang, "accepted", [word]);
  };

  /** Merges FieldWorks' added words for the open projects' vernacular languages into the workspace word lists (`pangloss import-fieldworks-words`). */
  const importWords = async () => {
    const root = listsRoot();
    if (!root) {
      void vscode.window.showInformationMessage("Vern: open a folder to import word lists into.");
      return;
    }
    const dir = fieldWorksWordListDir(
      process.platform,
      process.env,
      vscode.workspace.getConfiguration("vern.spell").get<string>("fieldWorksWordLists"),
    );
    if (!dir) {
      void vscode.window.showWarningMessage(
        "Vern: set vern.spell.fieldWorksWordLists to the folder with FieldWorks' added-word .dic files (on Windows it is %APPDATA%\\hunspell).",
      );
      return;
    }
    const binary = await deps.panglossBinary?.();
    if (!binary) {
      void vscode.window.showWarningMessage(
        "Vern: PanGloss is not available, so FieldWorks' words cannot be imported yet.",
      );
      return;
    }
    const languages = deps.vernacularLanguages?.() ?? [];
    try {
      const before = new Map(
        await Promise.all(
          languages.map(
            async (lang) => [lang, await store.load(root, lang).catch(() => undefined)] as const,
          ),
        ),
      );
      const { done, failed } = await importFieldWorksWords({
        binary,
        dir,
        root,
        languages,
        store,
      });
      // A list PanGloss refuses is said by `pushLists`, and is not counted as imported.
      const taken: ImportedWords[] = [];
      const unread: ImportedWords[] = [];
      for (const d of done) {
        const after = await store.load(root, d.lang).catch(() => undefined);
        const changed = [...new Set([...d.addedWords, ...changedWords(before.get(d.lang), after)])];
        const push = await pushLists(root, d.lang, true, changed);
        if (push === "refused") continue;
        (push === "taken" ? taken : unread).push(d);
        for (const word of changed) ignoreChanged.fire(word);
      }
      const addedIn = (list: readonly ImportedWords[]) => list.reduce((sum, d) => sum + d.added, 0);
      const filesOf = (list: readonly ImportedWords[]) => list.map((d) => d.file).join(", ");
      const countOf = (list: readonly ImportedWords[]) => {
        const n = addedIn(list);
        return `${n} new word${n === 1 ? "" : "s"} from ${filesOf(list)} into .pangloss/word-lists.<language>.toml.`;
      };
      const kept = done.reduce((n, d) => n + d.keptIgnored, 0);
      const skipped = done.flatMap((d) => d.skipped);
      const notes = [
        kept > 0
          ? `${kept} already on your ignored list stay${kept === 1 ? "s" : ""} ignored.`
          : "",
        skipped.length > 0
          ? `PanGloss left out ${skipped.length} entr${skipped.length === 1 ? "y" : "ies"} that hold${skipped.length === 1 ? "s" : ""} white space (first: ${JSON.stringify(skipped[0]?.entry)}, line ${skipped[0]?.line}).`
          : "",
      ].filter((n) => n !== "");
      if (done.length === 0 && failed.length === 0)
        void vscode.window.showInformationMessage(
          `Vern: no FieldWorks word list in ${dir} matches ${languages.join(", ") || "a project language"}.`,
        );
      else {
        const said = [
          ...(taken.length > 0 ? [`imported ${countOf(taken)}`] : []),
          ...(unread.length === 0
            ? []
            : addedIn(unread) === 0
              ? [`found no new words in ${filesOf(unread)}.`]
              : [`wrote ${countOf(unread)} PanGloss has not taken them into use yet.`]),
        ];
        // The notes are told also when every list was refused: what they name is not in the files.
        if (said.length > 0 || notes.length > 0)
          void vscode.window.showInformationMessage(
            ["Vern:", ...(said.length > 0 ? [said.join(" Vern also ")] : []), ...notes].join(" "),
          );
      }
      for (const f of failed)
        void vscode.window.showErrorMessage(
          `Vern: could not import the FieldWorks words for ${f.lang} from ${dir}: ${f.message}`,
        );
    } catch (e) {
      void vscode.window.showErrorMessage(
        `Vern: could not read FieldWorks word lists in ${dir}: ${(e as Error).message}`,
      );
    }
  };

  const fail = (r: Result<unknown>) => {
    if (!r.ok) void vscode.window.showErrorMessage(`Vern: ${r.error.message}`);
    return r.ok;
  };
  const warnOf = (r: Result<{ notice?: string }>) => {
    if (r.ok && r.value.notice) void vscode.window.showWarningMessage(`Vern: ${r.value.notice}`);
  };
  const addStem = async (project: string, o: StemOption) => {
    const r = await controller.addStem(project, o);
    if (fail(r) && r.ok) {
      void vscode.window.showInformationMessage(
        r.value.added
          ? `Vern: added the stem "${o.stem}".`
          : `Vern: "${o.stem}" was already added.`,
      );
      warnOf(r);
    }
  };
  const noteOf = (n: StemNote | undefined): vscode.InputBoxValidationMessage | null =>
    n
      ? {
          message: n.message,
          severity:
            n.kind === "refused" || n.kind === "stopped"
              ? vscode.InputBoxValidationSeverity.Error
              : n.kind === "unchecked"
                ? vscode.InputBoxValidationSeverity.Warning
                : vscode.InputBoxValidationSeverity.Info,
        }
      : null;
  const formUi: StemFormUi = {
    async pickClass(choices: readonly ClassChoice[]) {
      const pick = await vscode.window.showQuickPick(
        choices.map((c) => ({
          label: c.label,
          description: `${c.sampleRoots.length > 0 ? `e.g. ${c.sampleRoots.join(", ")}; ` : ""}${c.entryCount} entries${c.checkedAgainstGrammar ? "" : `, ${UNCHECKED_NOTE}`}`,
          choice: c,
        })),
        { placeHolder: "Word class of the stem" },
      );
      return pick?.choice;
    },
    askStem: ({ value, validate }) =>
      Promise.resolve(
        vscode.window.showInputBox({
          prompt: "Stem",
          value,
          validateInput: async (s) => noteOf(await validate(s)),
        }),
      ),
    async retry(message) {
      return (await vscode.window.showWarningMessage(`Vern: ${message}`, "Retry")) === "Retry";
    },
    askGloss: ({ value }) =>
      Promise.resolve(vscode.window.showInputBox({ prompt: "Gloss (optional)", value })),
  };
  const addStemOther = async (project: string, word: string, ui: StemFormUi = formUi) => {
    const r = await controller.addOther(project, word, ui);
    if (r && fail(r)) warnOf(r);
  };
  const editAdded = async (project: string) => {
    if (!(await controller.editAdded(project)))
      void vscode.window.showInformationMessage(
        "Vern: no words have been added to this grammar yet.",
      );
  };

  /** Moves the cursor to the next or previous finding of the active document, past the window VS Code marks (#283). */
  const step = async (direction: 1 | -1): Promise<SpellFinding | undefined> => {
    const editor = deps.shown.editors.active();
    if (!editor) return undefined;
    const findings = controller.findings(editor.document.uri.toString());
    if (findings.length === 0) {
      void vscode.window.showInformationMessage("Vern: every word in this document is recognized.");
      return undefined;
    }
    const m = marked.get(editor.document.uri.toString());
    if (m && m.doc.version !== m.version) {
      void vscode.window.showInformationMessage(
        "Vern: checking the edited text, try again in a moment.",
      );
      return undefined;
    }
    const at = editor.document.offsetAt(
      direction === 1 ? editor.selection.end : editor.selection.start,
    );
    const f =
      direction === 1
        ? (nextFinding(findings, at) ?? findings[0])
        : (previousFinding(findings, at) ?? findings.at(-1));
    if (!f) return undefined;
    const range = new vscode.Range(
      editor.document.positionAt(f.start),
      editor.document.positionAt(f.end),
    );
    const text = vscode.window.activeTextEditor;
    if (text) {
      text.selection = new vscode.Selection(range.start, range.end);
      text.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    } else await deps.shown.editors.reveal(editor.document.uri, range);
    return f;
  };

  const selector = (): vscode.DocumentFilter[] =>
    vscode.workspace
      .getConfiguration("vern")
      .get<vscode.DocumentFilter[]>("analysis.documentSelector") ?? [];
  let registration: vscode.Disposable | undefined;
  const registerActions = () => {
    registration?.dispose();
    registration = vscode.languages.registerCodeActionsProvider(selector(), provider, {
      providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.SourceFixAll],
    });
  };
  registerActions();

  // A list file changed on disk (a hand edit, a pull, a delete): PanGloss is sent the file again, or an empty document
  // when it is gone. It dedupes (`changed: false`), so Vern's own write, which also lands here, costs nothing. The words
  // whose place changed are told to the Words view, as for Add word and Ignore word, so it reads their class again.
  /** List files the person saved themselves (not autosave) and whose change has not arrived yet. */
  const savedByPerson = new Set<string>();

  const listChanged = async (uri: vscode.Uri) => {
    const root = listsRoot();
    // A folder other than the lists folder is not what PanGloss holds.
    if (!root || samePath(dirname(dirname(uri.fsPath))) !== samePath(root)) return;
    const asked = savedByPerson.delete(samePath(uri.fsPath));
    const tag = languageOfListFile(uri.fsPath);
    // A file that is gone is no longer refused, also when no engine is up to be sent the empty list.
    const gone = await store.readRaw(root, tag).then(
      (text) => text === undefined,
      () => false,
    );
    if (gone) deps.listRefusals?.gone(uri.fsPath);
    const read = () => store.load(root, tag).catch(() => undefined);
    // What counted as listed, too: from a broken file to a fixed one there are no two readings to compare.
    const counted = await ignoredWords(root, tag);
    const before = await read();
    store.invalidate(uri.fsPath);
    const after = await read();
    const changed = changedWords(before, after);
    try {
      await pushLists(root, tag, asked, changed);
    } catch (e) {
      deps.log(`Vern spell: could not send a changed word list: ${(e as Error).message}`);
    }
    const counts = await ignoredWords(root, tag);
    for (const word of new Set([...changed, ...differing(counted, counts)]))
      ignoreChanged.fire(word);
  };

  const forgetUri = (uri: vscode.Uri) => {
    const key = uri.toString();
    const under = (k: string) => k === key || k.startsWith(`${key}/`);
    const gone = new Set([...docs.keys(), ...published].filter(under));
    for (const k of gone) {
      holdback.onClose(k);
      docStats.closeDocument(k);
      clearTimeout(follow.get(k));
      follow.delete(k);
      controller.forget(k);
      clearMarked(k);
      const d = docs.get(k);
      if (d) deleted.add(k);
      docs.delete(k);
    }
  };

  const watchLists = (): vscode.Disposable => {
    const deleteWatcher = vscode.workspace.createFileSystemWatcher("**/*", true, true, false);
    const parts = [
      watchPangloss(
        listsRoot,
        "word-lists.*.toml",
        (u) => void listChanged(u),
        inputs.wordListsWatchOptions(languageOfListFile, emptyWordListsToml),
      ),
      vscode.workspace.onWillSaveTextDocument((e) => {
        const path = e.document.uri.fsPath;
        // Only the files the watcher above reports, which is what takes them out again.
        if (
          basename(dirname(path)) !== ".pangloss" ||
          !/^word-lists\..+\.toml$/.test(basename(path))
        )
          return;
        const key = samePath(path);
        if (e.reason === vscode.TextDocumentSaveReason.Manual) savedByPerson.add(key);
        else savedByPerson.delete(key);
      }),
      deleteWatcher,
      deleteWatcher.onDidDelete((uri) => forgetUri(uri)),
    ];
    return { dispose: () => parts.forEach((p) => void p.dispose()) };
  };

  const docByUri = (uri?: vscode.Uri): vscode.TextDocument | undefined =>
    uri
      ? (vscode.workspace.textDocuments.find((x) => x.uri.toString() === uri.toString()) ??
        docs.get(uri.toString()))
      : deps.shown.editors.active()?.document;

  context.subscriptions.push(
    collection,
    vscode.commands.registerCommand(IGNORE_COMMAND, ignoreWord),
    vscode.commands.registerCommand(ADD_WORD_COMMAND, addWord),
    vscode.commands.registerCommand(
      STILL_LOOKING_COMMAND,
      async (uri: vscode.Uri, start: number, word: string) => {
        const d = vscode.workspace.textDocuments.find((x) => x.uri.toString() === uri.toString());
        if (!d) return;
        await controller.answered(asDoc(d), start, word);
        if (vscode.window.activeTextEditor?.document === d)
          await vscode.commands.executeCommand("editor.action.quickFix");
        // The Rich editor has no command that opens its menu again.
        else if (deps.shown.editors.active()?.document === d)
          void vscode.window.showInformationMessage(
            "Vern: the suggestions are ready. Open Quick Fix on the word again.",
          );
      },
    ),
    vscode.commands.registerCommand(IMPORT_WORDS_COMMAND, importWords),
    vscode.commands.registerCommand(ADD_STEM_COMMAND, addStem),
    vscode.commands.registerCommand(ADD_STEM_OTHER_COMMAND, addStemOther),
    vscode.commands.registerCommand(EDIT_ADDED_COMMAND, editAdded),
    vscode.commands.registerCommand(NEXT_COMMAND, () => step(1)),
    vscode.commands.registerCommand(PREVIOUS_COMMAND, () => step(-1)),
    vscode.commands.registerCommand(CHECK_WHOLE_FILE_COMMAND, (uri?: vscode.Uri) => {
      const d = docByUri(uri);
      if (d && !d.isClosed) controller.setCheckWholeAnyway(track(d));
    }),
    vscode.commands.registerCommand(CHECK_OVERSIZE_COMMAND, (uri?: vscode.Uri, part?: Place) => {
      const d = docByUri(uri);
      if (!d || d.isClosed) return;
      controller.setCheckOversizeAnyway(track(d), part);
    }),
    vscode.commands.registerCommand(
      STOP_OVERSIZE_COMMAND,
      (uri: vscode.Uri, choices: readonly Place[]) => {
        const d = docByUri(uri);
        if (d && !d.isClosed) controller.stopCheckingAnyway(track(d), choices);
      },
    ),
    { dispose: () => registration?.dispose() },
    deps.openDocs.onInvalidate(() => {
      controller.clearMemos();
      void refreshAll();
    }),
    deps.openDocs.onClose((rec) => {
      holdback.onClose(rec.key);
      docStats.closeDocument(rec.key);
      clearTimeout(follow.get(rec.key));
      follow.delete(rec.key);
      controller.forget(rec.key);
      clearMarked(rec.key);
      docs.delete(rec.key);
    }),
    {
      dispose: () => {
        for (const key of [...outlined]) {
          outlined.delete(key);
          deps.shown.editors.setLiveDecorations(vscode.Uri.parse(key), "vern.marks", []);
        }
        spellEngines.clear();
        docStats.dispose();
        controller.dispose();
      },
    },
    vscode.workspace.onDidOpenTextDocument((d) => {
      deleted.delete(d.uri.toString());
      scheduleDoc(d);
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length > 0) {
        const key = e.document.uri.toString();
        const current = deps.shown.editors.active();
        controller.edited(key, e.contentChanges);
        // A Rich editor's change can be wider than what was typed: its caret, reported next, says where.
        if (current?.live && current.document.uri.toString() === key)
          holdback.onRichEdit(key, e.contentChanges);
        else if (holdback.onEdit(key, e.document, e.contentChanges)) {
          showWindow(key, true);
        }
        scheduleDoc(e.document, undefined, true);
      }
    }),
    deps.shown.editors.onDidChangeSelection((view, selections) => {
      const doc = view.document;
      const key = doc.uri.toString();
      let changed: boolean;
      if (!view.live) changed = holdback.onSelection(key, doc, selections);
      else {
        if (!deps.shown.editors.isActive(view) || view.documentVersion !== doc.version) return;
        changed = holdback.onRichSelection(key, doc, selections);
      }
      if (changed) showWindow(key, true);
    }),
    deps.shown.editors.onDidChangeVisibleRanges((e) => {
      scheduleDoc(e.document);
      followView(e.document);
    }),
    deps.shown.editors.onDidChangeVisible(() => {
      for (const m of marked.values()) followView(m.doc);
    }),
    { dispose: () => follow.forEach((t) => void clearTimeout(t)) },
    vscode.workspace.onDidCloseTextDocument((d) => {
      const key = d.uri.toString();
      holdback.onClose(key);
      docStats.closeDocument(key);
      controller.close(track(d));
      clearTimeout(follow.get(key));
      follow.delete(key);
      clearMarked(key, d);
      docs.delete(key);
      deleted.delete(key);
    }),
    vscode.workspace.onDidDeleteFiles((e) => {
      for (const f of e.files) forgetUri(f);
    }),
    vscode.workspace.onDidRenameFiles((e) => {
      for (const f of e.files) forgetUri(f.oldUri);
    }),
    deps.onEngineChange(() => {
      docStats.closeAll();
      void refreshAll();
    }),
    ...(deps.onLanguagesChange
      ? [
          deps.onLanguagesChange(() => {
            controller.clearMemos();
            void refreshAll();
          }),
        ]
      : []),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.analysis.documentSelector")) registerActions();
      if (e.affectsConfiguration("vern.spell.debounceMs")) controller.resetRunners();
      if (e.affectsConfiguration("vern.spell.sources")) {
        spellEngines.clear();
        controller.clearMemos();
      }
      if (
        e.affectsConfiguration("vern.spell.enabled") ||
        e.affectsConfiguration("vern.analysis.documentSelector")
      ) {
        void refreshAll();
      } else if (e.affectsConfiguration("vern.spell.severity")) {
        void controller.redraw(openEligibleDocs());
      } else if (e.affectsConfiguration("vern.spell")) {
        void refreshAll();
      }
    }),
  );
  void refreshAll();

  return {
    watchLists,
    findings: (uri) => controller.findings(uri.toString()),
    markedOf: (uri) => marked.get(uri.toString())?.markedCount ?? 0,
    refreshAll,
    clearCaches: () => {
      spellEngines.clear();
      docStats.closeAll();
      controller.clearMemos();
    },
    noteListSent: (path, document) => {
      inputs.noteListSent(path, document);
    },
    forgetListSent: () => {
      inputs.clearKind("word-lists");
    },
    spellEngine,
    ignoredWords,
    ignoreWords,
    addWords,
    onIgnoreChanged: ignoreChanged.event,
    onAccepted: acceptedShares.event,
    outcomeOf: (uri) => controller.outcomeOf(uri.toString()),
    progressOf: (uri) => controller.progressOf(uri.toString()),
    unroutedOf: (doc) => controller.unroutedOf(doc.uri.toString()),
    readFailed: (doc) => controller.readFailed(doc.uri.toString()),
    isVisibleOnly: (doc) => controller.isVisibleOnly(doc.uri.toString()),
    onOutcome: outcomes.event,
  };
}
