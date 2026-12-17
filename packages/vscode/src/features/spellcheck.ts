import { existsSync } from "node:fs";
import {
  type ClassChoice,
  CostTableRefusals,
  fieldWorksWordListDir,
  type PanGlossEngine,
  type Result,
  rootsPath,
  SpellEngine,
  UNCHECKED_NOTE,
} from "@vern/engine";
import * as vscode from "vscode";
import {
  projectClasses,
  type StemStoreDeps,
  saveNotice,
  saveStems,
  storeTarget,
} from "../added-stems.ts";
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
  SpellController,
  type SpellDoc,
  type SpellOutcome,
  type StemFormUi,
  type StemNote,
  type StemOption,
} from "../spell-controller.ts";
import type { SpellDictionaries } from "../spell-dictionaries.ts";
import { IgnoreLists, wordsFilePath } from "../spell-ignore.ts";
import { importFieldWorksWords } from "../spell-import.ts";
import { alignToLines, hasMarkup, touchesMarkup } from "../spell-lines.ts";
import { noticeGuessOnce } from "../spell-notices.ts";
import { mergeSpans, type Span, type TextEdit } from "../spell-ranges.ts";
import { nextFinding, previousFinding, windowIndexes } from "../spell-window.ts";
import {
  addOtherTitle,
  EDIT_ADDED_TITLE,
  MARKUP_NO_FIX_REASON,
  MARKUP_NO_FIX_TITLE,
  OPEN_A_FOLDER,
  STILL_LOOKING_TITLE,
  showDetailsTitle,
  wordIsFineNoFolderTitle,
  wordIsFineTitle,
} from "../spell-wording.ts";
import type { AnalysisFeature } from "./analysis.ts";
import type { ShownDocuments } from "./shown-documents.ts";
import type { SpellKeyboardFeature } from "./spell-keyboard.ts";

export interface SpellDeps {
  /** Which documents are shown, and by which text editors (a document in a custom editor has none). */
  shown: Pick<ShownDocuments, "textEditors">;
  analysis(): AnalysisFeature | undefined;
  /** A project's engine for work nobody asked for: failures are logged, never shown. */
  quietEngine(project?: string): Promise<PanGlossEngine | undefined>;
  /** A project is open (spell checking waits for one). */
  hasProject(): boolean;
  /** The open project or the engine changed. */
  onEngineChange: vscode.Event<void>;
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
  /** Forget what the spell engines remember (the refused cost-table keys) when a dictionary or a language's source changed. */
  clearCaches(): void;
  /** A project's spell engine, sharing its refused cost-table keys with the other engines of the project. */
  spellEngine(project: string): Promise<SpellEngine | undefined>;
  /** The ignore list of a workspace folder and language (empty when none or unreadable). */
  ignoredWords(root: string, lang: string | undefined): Promise<ReadonlySet<string>>;
  /** Adds words to the ignore list of a workspace folder and language (the Root finder's Ignore words). */
  ignoreWords(root: string, lang: string | undefined, words: readonly string[]): Promise<void>;
  /** A word was added to an ignore list. */
  onIgnoreChanged: vscode.Event<string>;
  /** The accepted words of each finished check (O30), `undefined` counts when a document has none. */
  onAccepted: vscode.Event<AcceptedShareEvent>;
  /** How the latest run of a document went (#225); undefined before any run or for a document not checked. */
  outcomeOf(uri: vscode.Uri): SpellOutcome | undefined;
  /** Words checked and an estimate of all of them while a document's batches run (#225). */
  progressOf(uri: vscode.Uri): { done: number; total: number } | undefined;
  /** A document's outcome or progress changed (or was forgotten). */
  onOutcome: vscode.Event<string>;
}

export interface AcceptedShareEvent {
  document: vscode.TextDocument;
  share: AcceptedShare | undefined;
}

const SOURCE = "Vern spell";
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

/** The document's length without reading its text. */
const docLength = (doc: vscode.TextDocument): number =>
  doc.lineCount === 0 ? 0 : doc.offsetAt(doc.lineAt(doc.lineCount - 1).range.end);

/** Lines read beyond the screen each way, so a short scroll finds its lines checked. */
const VISIBLE_MARGIN_LINES = 40;

/** What the text editors showing `doc` can see right now, without a margin; the whole document when none does. */
function viewOffsets(doc: vscode.TextDocument, shown: Pick<ShownDocuments, "textEditors">): Span[] {
  const editors = shown.textEditors(doc);
  if (editors.length === 0) return [[0, docLength(doc)]];
  return mergeSpans(
    editors.flatMap((e) =>
      e.visibleRanges.map((r): Span => [doc.offsetAt(r.start), doc.offsetAt(r.end)]),
    ),
  );
}

/** What the text editors showing `doc` can see, with a margin; the whole document when none does, as for a document in a custom editor (#103). */
function visibleOffsets(
  doc: vscode.TextDocument,
  shown: Pick<ShownDocuments, "textEditors">,
): Span[] {
  const editors = shown.textEditors(doc);
  if (editors.length === 0) return [[0, docLength(doc)]];
  return mergeSpans(
    editors.flatMap((e) =>
      e.visibleRanges.map((r): Span => {
        const first = Math.max(0, r.start.line - VISIBLE_MARGIN_LINES);
        const last = Math.min(doc.lineCount - 1, r.end.line + VISIBLE_MARGIN_LINES);
        return [
          doc.offsetAt(new vscode.Position(first, 0)),
          doc.offsetAt(doc.lineAt(last).range.end),
        ];
      }),
    ),
  );
}

const asDoc = (d: vscode.TextDocument): vscode.TextDocument & SpellDoc =>
  Object.create(d, { key: { get: () => d.uri.toString() } });

/**
 * Squiggles on vernacular words PanGloss does not accept (`check`), a quick fix per suggestion (`suggest`, asked
 * only when the lightbulb is), "This word is fine" (the word joins `.pangloss/words.<lang>.txt`, applied after the verdict, as does
 * `.pangloss/ignore.<lang>.txt`, which the Words view and Root finder still write; FieldWorks' added words
 * are imported into the first) and, for wrong-script words, the fix that came with the verdict plus `source.fixAll`. Severity is per
 * category (`vern.spell.severity.*`), all in the Problems panel. The logic is in
 * `SpellController`; this file is the vscode wiring.
 */
export function register(context: vscode.ExtensionContext, deps: SpellDeps): SpellFeature {
  const collection = vscode.languages.createDiagnosticCollection("vern-spell");
  const caches = new Map<string, CostTableRefusals>();
  const docs = new Map<string, vscode.TextDocument>();
  // Open documents whose file was deleted or renamed away, until they are opened again.
  const deleted = new Set<string>();
  // Uris with diagnostics in the collection, so a delete of anything else is a no-op.
  const published = new Set<string>();
  // What VS Code holds per document: the findings of the last run and the indexes of those given as diagnostics (#283).
  const marked = new Map<
    string,
    {
      doc: vscode.TextDocument;
      findings: readonly SpellFinding[];
      indexes: number[];
      /** The document version the findings were made for: after an edit their offsets are stale until the next publish. */
      version: number;
    }
  >();
  const follow = new Map<string, ReturnType<typeof setTimeout>>();
  // The letters PanGloss names inside a rejected word (a wrong-script look-alike, a letter outside the alphabet) are
  // outlined in the editor; the squiggle still covers the word. Theme colours, so light and dark both read.
  const markType = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor("editor.findMatchHighlightBackground"),
    border: "1px solid",
    borderColor: new vscode.ThemeColor("editorWarning.foreground"),
    borderRadius: "2px",
  });
  context.subscriptions.push(markType);
  /** Outlines `findings`' letters in every editor showing the document; none clears them. */
  const outlined = new Set<string>();
  const paintMarks = (doc: vscode.TextDocument, findings: readonly SpellFinding[]): void => {
    const key = doc.uri.toString();
    // A document that has no outlines and gets none costs nothing: a large file redraws its window on every scroll.
    if (!outlined.has(key) && !findings.some((f) => f.marks?.length)) return;
    // A mark is the word's own offset plus the letter's; where markup inside the word (an entity, an inline marker)
    // makes the raw text differ from the decoded word, the document no longer reads the letter there: draw nothing.
    const ranges = findings.flatMap((f) =>
      (f.marks ?? []).flatMap((m) => {
        const r = new vscode.Range(doc.positionAt(m.start), doc.positionAt(m.end));
        return doc.getText(r) === m.letter ? [r] : [];
      }),
    );
    if (ranges.length > 0) outlined.add(key);
    else outlined.delete(key);
    for (const e of vscode.window.visibleTextEditors)
      if (e.document.uri.toString() === key) e.setDecorations(markType, ranges);
  };
  const lists = new IgnoreLists("ignore");
  const wordLists = new IgnoreLists("words");
  const rootOf = (uri: vscode.Uri): string | undefined =>
    (vscode.workspace.getWorkspaceFolder(uri) ?? vscode.workspace.workspaceFolders?.[0])?.uri
      .fsPath;

  const ignoreChanged = new vscode.EventEmitter<string>();
  context.subscriptions.push(ignoreChanged);
  const acceptedShares = new vscode.EventEmitter<AcceptedShareEvent>();
  context.subscriptions.push(acceptedShares);
  const outcomes = new vscode.EventEmitter<string>();
  context.subscriptions.push(outcomes);
  async function spellEngine(project: string): Promise<SpellEngine | undefined> {
    const engine = await deps.quietEngine(project);
    if (!engine) return undefined;
    const cache = caches.get(project) ?? new CostTableRefusals();
    caches.set(project, cache);
    return new SpellEngine(engine, {
      cache,
      ...suggestSettings(),
      costTable: (lang) => deps.keyboard?.costTable(project, lang),
      log: deps.log,
    });
  }
  async function ignoredWords(root: string, lang: string | undefined) {
    try {
      // Accepted words and ignored words both leave a word unflagged: one set, applied after the verdict.
      return new Set([...(await lists.load(root, lang)), ...(await wordLists.load(root, lang))]);
    } catch (e) {
      // An unreadable list must not stop the check: say so and carry on without it.
      deps.log(
        `Vern spell: could not read the word lists of ${lang ?? "the session language"}: ${(e as Error).message}`,
      );
      return new Set<string>();
    }
  }

  const stores = deps.addedStems;
  const addedStems: AddedStemsPort | undefined = stores && {
    classes: (project) => projectClasses(stores, project),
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
      // The grammar accepts different words now: what was remembered about it is stale.
      caches.clear();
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

  /**
   * Gives VS Code the diagnostics for a document: every finding when they fit, else the window around what the editors
   * show (#283). The collection is set only when the chosen findings changed, so a scroll within them costs nothing.
   */
  function showWindow(key: string, force = false): void {
    const m = marked.get(key);
    if (!m) return;
    // Findings of an older version have stale offsets: leave what VS Code holds until the recheck publishes.
    if (m.doc.version !== m.version) return;
    const indexes = windowIndexes(m.findings, viewOffsets(m.doc, deps.shown));
    const same =
      !force && indexes.length === m.indexes.length && indexes.every((v, i) => v === m.indexes[i]);
    // Repainted even when the window is the same: a new editor of the document starts with no outlines.
    paintMarks(
      m.doc,
      indexes.map((i) => m.findings[i] as SpellFinding),
    );
    if (same) return;
    m.indexes = indexes;
    const severity = settings().severity;
    collection.set(
      m.doc.uri,
      indexes.map((i) => {
        const f = m.findings[i] as SpellFinding;
        const d = new vscode.Diagnostic(
          new vscode.Range(m.doc.positionAt(f.start), m.doc.positionAt(f.end)),
          messageOf(f),
          diagSeverity(severity[f.category]),
        );
        d.source = SOURCE;
        d.code = f.category;
        return d;
      }),
    );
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

  const controller = new SpellController<vscode.TextDocument & SpellDoc>({
    settings,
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
    words: async (doc, signal, range) =>
      (await deps.analysis()?.quietWords(doc, signal, range)) ?? [],
    visible: (doc) => visibleOffsets(doc, deps.shown),
    isActive: (doc) => vscode.window.activeTextEditor?.document === doc,
    length: (doc) => docLength(doc),
    markup: (doc, e) => touchesMarkup(doc, e),
    hasMarkup: (doc) => hasMarkup(doc.getText()),
    align: (doc, r) => alignToLines(doc, r),
    spellOf: spellEngine,
    ignored: async (doc, lang) => {
      const root = rootOf(doc.uri);
      return root ? ignoredWords(root, lang) : new Set();
    },
    publish: (doc, findings) => {
      published.add(doc.uri.toString());
      deps.keyboard?.show(findings.find((f) => f.lang)?.lang);
      marked.set(doc.uri.toString(), { doc, findings, indexes: [], version: doc.version });
      showWindow(doc.uri.toString(), true);
    },
    settled: (doc) => {
      // A run ended and the findings are still those of older text: it could not recheck (no engine, over the cap, not
      // shown), so the squiggles are for text that is gone and must not stay, nor stop following the view.
      const m = marked.get(doc.uri.toString());
      if (m && m.doc.version !== m.version) {
        marked.delete(doc.uri.toString());
        published.delete(doc.uri.toString());
        collection.delete(doc.uri);
        paintMarks(doc, []);
      }
    },
    clear: (doc) => {
      published.delete(doc.uri.toString());
      marked.delete(doc.uri.toString());
      collection.delete(doc.uri);
      paintMarks(doc, []);
    },
    accepted: (document, share) => acceptedShares.fire({ document, share }),
    outcomeChanged: (key) => outcomes.fire(key),
    log: deps.log,
  });

  const track = (d: vscode.TextDocument) => {
    docs.set(d.uri.toString(), d);
    return asDoc(d);
  };
  const scheduleDoc = (d: vscode.TextDocument, delay?: number, edits?: readonly TextEdit[]) =>
    controller.schedule(track(d), delay, edits);

  async function refreshAll(): Promise<void> {
    // A document VS Code still lists after a delete or a lost close event must not get its diagnostics back.
    controller.refresh(
      [...vscode.workspace.textDocuments]
        .filter((d) => !d.isClosed && !deleted.has(d.uri.toString()))
        .map(track),
    );
  }

  function dropListed(root: string, lang: string | undefined, words: readonly string[]): void {
    controller.dropWords(
      [...vscode.workspace.textDocuments]
        .filter((d) => !d.isClosed && !deleted.has(d.uri.toString()) && rootOf(d.uri) === root)
        .map(track),
      lang,
      words,
    );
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
    const why = new vscode.CodeAction(MARKUP_NO_FIX_TITLE, vscode.CodeActionKind.QuickFix);
    why.diagnostics = [d];
    why.disabled = { reason: MARKUP_NO_FIX_REASON };
    const fine = new vscode.CodeAction(
      root
        ? wordIsFineTitle(f.word, vscode.workspace.asRelativePath(wordsFilePath(root, f.lang)))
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
    return [why, fine, show];
  }

  const provider: vscode.CodeActionProvider = {
    async provideCodeActions(doc, _range, ctx, token) {
      const abort = new AbortController();
      token.onCancellationRequested(() => abort.abort());
      const actions: vscode.CodeAction[] = [];
      const wants = (k: vscode.CodeActionKind) => !ctx.only || ctx.only.contains(k);
      const root = rootOf(doc.uri);
      if (wants(vscode.CodeActionKind.QuickFix)) {
        for (const d of ctx.diagnostics.filter((x) => x.source === SOURCE)) {
          const r = await controller.fixesFor(
            asDoc(doc),
            doc.offsetAt(d.range.start),
            doc.getText(d.range),
            abort.signal,
          );
          if (!r) {
            actions.push(...markupActions(doc, d, root));
            continue;
          }
          for (const fix of r.fixes) {
            const a = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
            a.diagnostics = [d];
            a.edit = new vscode.WorkspaceEdit();
            a.edit.replace(doc.uri, d.range, fix.replacement);
            actions.push(a);
          }
          if (r.stillLooking) {
            const a = new vscode.CodeAction(STILL_LOOKING_TITLE, vscode.CodeActionKind.QuickFix);
            a.diagnostics = [d];
            a.command = {
              command: STILL_LOOKING_COMMAND,
              title: "Still looking",
              arguments: [doc.uri, doc.offsetAt(d.range.start), doc.getText(d.range)],
            };
            actions.push(a);
          }
          // The plain entry first (this word is fine), then the ones for linguists below it.
          const fine = new vscode.CodeAction(
            root
              ? wordIsFineTitle(
                  r.finding.word,
                  vscode.workspace.asRelativePath(wordsFilePath(root, r.finding.lang)),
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
      }
      const all = controller.scriptFixes(asDoc(doc));
      if (all.length > 0 && wants(vscode.CodeActionKind.SourceFixAll)) {
        const a = new vscode.CodeAction(
          "Fix all wrong-script letters",
          vscode.CodeActionKind.SourceFixAll,
        );
        a.edit = new vscode.WorkspaceEdit();
        for (const f of all) {
          const range = new vscode.Range(doc.positionAt(f.start), doc.positionAt(f.end));
          // A word edited since the run is left for the next one.
          if (doc.getText(range) === f.word) a.edit.replace(doc.uri, range, f.replacement);
        }
        actions.push(a);
      }
      return actions;
    },
  };

  /** Adds words to a folder's list for a language, then rechecks the open documents once. */
  async function ignoreWords(root: string, lang: string | undefined, words: readonly string[]) {
    try {
      for (const word of words) await lists.add(root, lang, word);
    } catch (e) {
      deps.log(`Vern spell: could not write the ignore list: ${(e as Error).message}`);
      return;
    }
    // A word on a list only removes findings: drop the held ones, no new `check` (a document mid-run is rechecked).
    dropListed(root, lang, words);
    for (const word of words) ignoreChanged.fire(word);
  }

  const ignoreWord = async (uri: vscode.Uri, lang: string | undefined, word: string) => {
    const root = rootOf(uri);
    if (root) await ignoreWords(root, lang, [word]);
  };

  const addWord = async (uri: vscode.Uri, lang: string | undefined, word: string) => {
    const root = rootOf(uri);
    if (!root) {
      const open = "Open Folder";
      const pick = await vscode.window.showWarningMessage(`Vern: ${OPEN_A_FOLDER}`, open);
      if (pick === open) await vscode.commands.executeCommand("workbench.action.files.openFolder");
      return;
    }
    try {
      await wordLists.add(root, lang, word);
    } catch (e) {
      deps.log(`Vern spell: could not write the word list: ${(e as Error).message}`);
      return;
    }
    dropListed(root, lang, [word]);
    ignoreChanged.fire(word);
  };

  /** Copies FieldWorks' added words for the open projects' vernacular languages into the workspace word lists. */
  const importWords = async () => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length === 0) {
      void vscode.window.showInformationMessage("Vern: open a folder to import word lists into.");
      return;
    }
    // The lists are per workspace folder: with several, ask which one gets the words.
    const folder =
      folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick();
    if (!folder) return;
    const root = folder.uri.fsPath;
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
    const languages = deps.vernacularLanguages?.() ?? [];
    try {
      const defaultLanguage = deps.defaultVernacular?.();
      const done = await importFieldWorksWords({
        dir,
        root,
        languages,
        ...(defaultLanguage ? { defaultLanguage } : {}),
        words: wordLists,
      });
      const added = done.reduce((n, d) => n + d.added, 0);
      void vscode.window.showInformationMessage(
        done.length === 0
          ? `Vern: no FieldWorks word list in ${dir} matches ${languages.join(", ") || "a project language"}.`
          : `Vern: imported ${added} new word${added === 1 ? "" : "s"} from ${done.map((d) => d.file).join(", ")} into .pangloss/words.<language>.txt.`,
      );
      if (added > 0) void refreshAll();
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
  /** The save's notice (stems PanGloss cannot use, a refusal and its reason) is a warning, never only a log line. */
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
  // The "Other..." form as prompts: class, then the stem with its live preview, then the gloss.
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
    const editor = vscode.window.activeTextEditor;
    if (!editor) return undefined;
    const findings = controller.findings(editor.document.uri.toString());
    if (findings.length === 0) {
      void vscode.window.showInformationMessage("Vern: every word in this document is recognized.");
      return undefined;
    }
    // After an edit the findings are those of the older text until the recheck lands: do not step to shifted places.
    const m = marked.get(editor.document.uri.toString());
    if (m && m.doc.version !== m.version) {
      void vscode.window.showInformationMessage(
        "Vern: checking the edited text, try again in a moment.",
      );
      return undefined;
    }
    // The word Next/Previous went to stays selected: Next goes on from its end, Previous from its start.
    const at = editor.document.offsetAt(
      direction === 1 ? editor.selection.end : editor.selection.start,
    );
    // Past the last (or before the first) word the search starts again at the other end.
    const f =
      direction === 1
        ? (nextFinding(findings, at) ?? findings[0])
        : (previousFinding(findings, at) ?? findings.at(-1));
    if (!f) return undefined;
    const range = new vscode.Range(
      editor.document.positionAt(f.start),
      editor.document.positionAt(f.end),
    );
    editor.selection = new vscode.Selection(range.start, range.end);
    editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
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

  // The lists are plain files people may edit or commit: reload them when one changes.
  const recheckAll = () => {
    lists.invalidate();
    wordLists.invalidate();
    void refreshAll();
  };
  // Decided by content, not by who wrote it: the file is read again and compared with the words held. Vern's own
  // append is the same (nothing to do); only new words (a hand edit) are dropped from the findings; a removed word,
  // a deleted file or a list never loaded rechecks everything.
  const listChanged = async (uri: vscode.Uri) => {
    try {
      const changes = [await lists.compare(uri.fsPath), await wordLists.compare(uri.fsPath)];
      if (changes.every((c) => c.kind === "unknown") || changes.some((c) => c.kind === "removed"))
        return recheckAll();
      for (const c of changes) if (c.kind === "added") dropListed(c.root, c.lang, c.words);
    } catch (e) {
      deps.log(`Vern spell: could not read a changed word list: ${(e as Error).message}`);
      recheckAll();
    }
  };

  // vern has no "keep problems for unopened files" setting, so a closed document always clears.
  const forgetUri = (uri: vscode.Uri) => {
    const key = uri.toString();
    const under = (k: string) => k === key || k.startsWith(`${key}/`);
    const gone = new Set([...docs.keys(), ...published].filter(under));
    // Early exit: a file never opened or checked has nothing to clear.
    for (const k of gone) {
      controller.forget(k);
      marked.delete(k);
      const d = docs.get(k);
      collection.delete(d ? d.uri : vscode.Uri.parse(k));
      if (d) deleted.add(k);
      published.delete(k);
      docs.delete(k);
    }
  };
  /** The two file watchers; the caller starts them once a project is chosen and disposes them with it (#482). */
  const watchLists = (): vscode.Disposable => {
    const watcher = vscode.workspace.createFileSystemWatcher("**/.pangloss/{ignore,words}.*.txt");
    const deleteWatcher = vscode.workspace.createFileSystemWatcher("**/*", true, true, false);
    const parts = [
      watcher,
      watcher.onDidChange((u) => void listChanged(u)),
      watcher.onDidCreate((u) => void listChanged(u)),
      watcher.onDidDelete((u) => void listChanged(u)),
      deleteWatcher,
      deleteWatcher.onDidDelete((uri) => forgetUri(uri)),
    ];
    return { dispose: () => parts.forEach((p) => void p.dispose()) };
  };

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
        // The menu that opens now asks again without a first answer, so it ends in the final one.
        if (vscode.window.activeTextEditor?.document === d)
          await vscode.commands.executeCommand("editor.action.quickFix");
      },
    ),
    vscode.commands.registerCommand(IMPORT_WORDS_COMMAND, importWords),
    vscode.commands.registerCommand(ADD_STEM_COMMAND, addStem),
    vscode.commands.registerCommand(ADD_STEM_OTHER_COMMAND, addStemOther),
    vscode.commands.registerCommand(EDIT_ADDED_COMMAND, editAdded),
    vscode.commands.registerCommand(NEXT_COMMAND, () => step(1)),
    vscode.commands.registerCommand(PREVIOUS_COMMAND, () => step(-1)),
    { dispose: () => registration?.dispose() },
    { dispose: () => controller.dispose() },
    vscode.workspace.onDidOpenTextDocument((d) => {
      deleted.delete(d.uri.toString());
      scheduleDoc(d);
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length > 0)
        scheduleDoc(
          e.document,
          undefined,
          e.contentChanges.map((c) => ({
            start: c.rangeOffset,
            oldLength: c.rangeLength,
            newLength: c.text.length,
          })),
        );
    }),
    // Scrolling reads only the lines that came into view.
    vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
      scheduleDoc(e.textEditor.document);
      followView(e.textEditor.document);
    }),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      for (const m of marked.values()) followView(m.doc);
    }),
    { dispose: () => follow.forEach((t) => void clearTimeout(t)) },
    vscode.workspace.onDidCloseTextDocument((d) => {
      controller.close(track(d));
      marked.delete(d.uri.toString());
      clearTimeout(follow.get(d.uri.toString()));
      follow.delete(d.uri.toString());
      docs.delete(d.uri.toString());
      published.delete(d.uri.toString());
      deleted.delete(d.uri.toString());
      collection.delete(d.uri);
    }),
    // A deleted or renamed-away file (or folder) loses its diagnostics whether or not it is open.
    vscode.workspace.onDidDeleteFiles((e) => {
      for (const f of e.files) forgetUri(f);
    }),
    vscode.workspace.onDidRenameFiles((e) => {
      for (const f of e.files) forgetUri(f.oldUri);
    }),
    deps.onEngineChange(() => void refreshAll()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.analysis.documentSelector")) registerActions();
      if (e.affectsConfiguration("vern.spell.debounceMs")) controller.resetRunners();
      // The source of a language changed: nothing of the old source is kept.
      if (e.affectsConfiguration("vern.spell.sources")) caches.clear();
      if (
        e.affectsConfiguration("vern.spell") ||
        e.affectsConfiguration("vern.analysis.documentSelector")
      )
        void refreshAll();
    }),
  );
  void refreshAll();

  return {
    watchLists,
    findings: (uri) => controller.findings(uri.toString()),
    markedOf: (uri) => marked.get(uri.toString())?.indexes.length ?? 0,
    refreshAll,
    clearCaches: () => caches.clear(),
    spellEngine,
    ignoredWords,
    ignoreWords,
    onIgnoreChanged: ignoreChanged.event,
    onAccepted: acceptedShares.event,
    outcomeOf: (uri) => controller.outcomeOf(uri.toString()),
    progressOf: (uri) => controller.progressOf(uri.toString()),
    onOutcome: outcomes.event,
  };
}
