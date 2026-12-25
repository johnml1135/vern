import {
  type CatalogProject,
  compileWordPattern,
  DEFAULT_MAX_WORDFORMS,
  DEFAULT_SEARCH_LIMITS,
  type Occurrence,
  type PanGlossEngine,
  patchExceedsLimits,
  patchWorkspaceWords,
  type ReportProvenance,
  type Result,
  readRoots,
  type SourceFile,
  type SpellEngine,
  scanIsLimited,
  verdictOf,
  type WorkspaceWords,
  workspaceWordforms,
} from "@vern/engine";
import * as vscode from "vscode";
import { plural } from "../format.ts";
import { routingOf } from "../grammar-catalog.ts";
import type { LanguageHost } from "../language-host.ts";
import { openPlace } from "../open-place.ts";
import type { ProjectNames } from "../project-names.ts";
import type { ProjectEvent } from "../project-registry.ts";
import { OPEN_A_FOLDER } from "../spell-wording.ts";
import {
  inScope,
  type ProvenanceProject,
  provenanceOf,
  type ReportScope,
  type ScanStamp,
  scopedScan,
} from "../word-report.ts";
import { leftOutNotes, unknownRows } from "../words-add-roots.ts";
import {
  ALL_LANGUAGES,
  bucketChoices,
  bucketSummary,
  bucketTotals,
  coverageMessage,
  filterLabel,
  filterPattern,
  GROUP_ICON,
  type GroupView,
  groupDescription,
  type LanguageView,
  languageChoices,
  messageLead,
  NO_FILTER,
  type PlaceRow,
  placesOf,
  ScanInvalidator,
  SharedScan,
  shareLabel,
  visibleLanguages,
  type WordGroupKey,
  type WordRow,
  WordsController,
  type WordsDeps as WordsControllerDeps,
  type WordsFilter,
} from "../words-controller.ts";
import {
  type DecisionItem,
  type DecisionOutcome,
  decisionSummary,
  dedupeDecisionItems,
  groupByLanguage,
  type WordDecision,
} from "../words-decide.ts";
import { planFix, scriptFixOf } from "../words-fix.ts";
import { guardClassify, type StampedClasses } from "../words-stamps.ts";
import {
  bucketNote,
  copyReasonList,
  copyText,
  fixChangesText,
  formatPlaces,
  policyKeyOf,
  rowFlags,
  whyLines,
} from "../words-why.ts";
import type { Editors } from "./editors.ts";
import type { RootsFeature } from "./roots.ts";
import type { SearchFeature } from "./search.ts";
import { TEXT_POLICY_COMMAND } from "./text-policy.ts";
import { applyScriptFix, type RescanResult } from "./words-fix-apply.ts";

export const WORDS_VIEW = "vern.words";

export interface WordsDeps {
  editors: Editors;
  search: SearchFeature;
  languages: LanguageHost;
  /** What a span can be routed to, as last synced. */
  catalog(): Promise<CatalogProject[]>;
  defaultProject(): string | undefined;
  /** A project's engine, loaded on first use (reading a language's words needs its segmenter). */
  engineFor(project: string): Promise<Result<PanGlossEngine>>;
  /** An engine that is ready now; nothing is started. Other languages are asked only through these. */
  loadedEngine(project: string): PanGlossEngine | undefined;
  /** What to call a project: `label` on screen, `shared` in text that leaves the window or reaches the log. */
  names: Pick<ProjectNames, "label" | "shared">;
  /** The spell engine of a project on the squiggles' shared cache, and the ignore/accepted lists. */
  spell: {
    spellEngine(project: string): Promise<SpellEngine | undefined>;
    ignoredWords(root: string, lang: string | undefined): Promise<ReadonlySet<string>>;
    ignoreWords(root: string, lang: string | undefined, words: readonly string[]): Promise<boolean>;
    addWords(root: string, lang: string | undefined, words: readonly string[]): Promise<boolean>;
    onIgnoreChanged: vscode.Event<string>;
  };
  /** Languages with an installed Hunspell pack, and whether the loaded PanGloss takes them. */
  dictionaryTags(): string[];
  dictionaryFlag(): boolean | Promise<boolean>;
  /** PanGloss's restarts: `epoch` moves at each one, `settled` resolves when none is under way. */
  engine: { epoch(): number; settled(): Promise<void> };
  /** Typed project lifecycle events from `ProjectRegistry`. */
  onProjectEvent: (listener: (event: ProjectEvent) => void) => vscode.Disposable;
  /** Add Root for several rows at once (vern#541). */
  addRoots: RootsFeature["addMany"];
  /** Whether a project is chosen; with none the view reads nothing and shows its first-use text (#494). */
  chosen(): boolean;
  log(line: string): void;
}

export interface WordsFeature {
  controller: WordsController;
  /** The view's message line, which carries the known share, the language and the filter (#354, #378). For tests. */
  message(): string | undefined;
  /** Reads every word's class again after the grammar took new roots: a new root can make other forms parse too. */
  recheck(): Promise<void>;
  /**
   * Queues a verdict-only reclassification after a roots file changed on disk (vern#565, #697): debounced through the
   * scan invalidator so a burst is one update, deferred while hidden, and combined with any file edits in the burst.
   */
  rootsChanged(): void;
  /** The words of the selected word rows of the tree. For tests. */
  selected(): string[];
  /**
   * Another controller over the same reading (workspace scan, verdicts, other languages, ignore lists) with its
   * own filter, for views that count words their own way (the Root finder). `changed` is called as it moves.
   */
  createController(changed: () => void): WordsController;
  /**
   * A controller for the word report: the same reading, narrowed to a scope. It reuses the scan the Words view or
   * the Root finder already made and reads the workspace once only when there is none; nothing is scanned twice.
   */
  reportController(scope: ReportScope, changed: () => void, stamp?: ScanStamp): WordsController;
  /**
   * The source files of a scope, for the report's morpheme search only (the scan keeps wordforms, not text):
   * a morpheme asks PanGloss about each word's parse, which needs the files' own spans.
   */
  filesIn(scope: ReportScope, signal: AbortSignal): Promise<ScopedFiles | undefined>;
  /** True when files changed since the report took its scan (`reportController`'s stamp). */
  scanStale(stamp: ScanStamp): boolean;
  /**
   * The grammars (id, config hash, PanGloss version) of the loaded projects and the settings and word lists in
   * force, for the word report's header (#223).
   */
  provenance(): Promise<ReportProvenance>;
  /** A saved, renamed, deleted or new file made the shared scan stale and it was dropped. */
  onScanInvalidated: vscode.Event<void>;
  /** Drops the shared scan, and reads again, when `catalog` routes words differently than it did. */
  follow(catalog: readonly CatalogProject[]): void;
  /** Starts watching the disk for changes made outside VS Code; dispose stops it. Run it while a project is chosen. */
  watchFiles(): vscode.Disposable;
  /** Reads of the workspace begun so far, whole and patched (changed files only), and whether the view is stale while hidden. For tests (#470). */
  scanCounts(): {
    full: number;
    patched: number;
    staleHidden: boolean;
    settled: boolean;
  };
}

export interface ScopedFiles {
  files: SourceFile[];
  uris: ReadonlyMap<string, vscode.Uri>;
}

type Node =
  | { kind: "language"; view: LanguageView }
  | { kind: "group"; project: string | undefined; group: GroupView }
  | { kind: "word"; project: string | undefined; group: WordGroupKey; row: WordRow }
  | { kind: "place"; project: string | undefined; word: string; place: PlaceRow }
  | { kind: "why"; project: string | undefined; word: string; line: string; ruleId?: string };

const GROUP_LABEL: Record<WordGroupKey, string> = {
  unknown: "Unknown",
  accepted: "Accepted",
  "other-language": "Other language",
  ignored: "Ignored",
  undecided: "Not decided",
};

/** The filter box: an input box with the Match Case and Regular Expression toggles of VS Code's search. */
export function askFilter(current: WordsFilter): Promise<WordsFilter | undefined> {
  return new Promise((resolve) => {
    const box = vscode.window.createInputBox();
    let now = current;
    const caseButton = (): vscode.QuickInputButton => ({
      iconPath: new vscode.ThemeIcon("case-sensitive"),
      tooltip: "Match Case",
      toggle: { checked: now.matchCase },
    });
    const regexButton = (): vscode.QuickInputButton => ({
      iconPath: new vscode.ThemeIcon("regex"),
      tooltip: "Use Regular Expression",
      toggle: { checked: now.regex },
    });
    const buttons = () => [caseButton(), regexButton()];
    const check = () => {
      const t = compileWordPattern(filterPattern(now));
      box.validationMessage = t.ok ? undefined : t.error.message;
    };
    box.title = "Vern: Filter Words";
    box.prompt =
      "Match case and regular expression are the buttons at the right. Empty shows every word.";
    box.value = now.text;
    box.buttons = buttons();
    check();
    let done = false;
    const finish = (v: WordsFilter | undefined) => {
      if (done) return;
      done = true;
      box.dispose();
      resolve(v);
    };
    box.onDidChangeValue((v) => {
      now = { ...now, text: v };
      check();
    });
    box.onDidTriggerButton((b) => {
      const t = b.tooltip === "Match Case" ? "matchCase" : "regex";
      now = { ...now, [t]: !now[t] };
      box.buttons = buttons();
      check();
    });
    // An invalid pattern keeps the box open with its message: Enter must not drop the filter.
    box.onDidAccept(() => {
      if (!box.validationMessage) finish(now);
    });
    box.onDidHide(() => finish(undefined));
    box.show();
  });
}

/** The `vern.words.maxWordforms` setting: the most distinct words a scan keeps. */
export function wordsLimit(): number {
  const v = vscode.workspace.getConfiguration("vern").get<number>("words.maxWordforms");
  return typeof v === "number" && Number.isFinite(v) && v >= 1
    ? Math.floor(v)
    : DEFAULT_MAX_WORDFORMS;
}

/** The Words view (#135): workspace wordforms per language, grouped by where they stand, with a regex filter. */
export function register(context: vscode.ExtensionContext, deps: WordsDeps): WordsFeature {
  /** Where each file of the last scan was read from, so a click can open it. */
  let uris: ReadonlyMap<string, vscode.Uri> = new Map();
  const treeChanged = new vscode.EventEmitter<Node | undefined>();
  /** The filter as typed, with its toggles; the controller holds the compiled pattern. */
  let filter: WordsFilter = NO_FILTER;
  /** The language the view is narrowed to (`languageKey`), or all. */
  let language = ALL_LANGUAGES;

  /** Paths deleted while a scan is in flight: checked against `uris` via `touch` once the scan commits. */
  const pendingDeletes = new Set<string>();
  /** One scan for the tree and the Root finder: neither reads the workspace twice. */
  const shared = new SharedScan(undefined, (ok) => {
    const paths = [...pendingDeletes];
    pendingDeletes.clear();
    if (ok && started && paths.length > 0) invalidator.touch(paths);
  });
  /**
   * The wordforms of the workspace's files, or of `only` (fsPaths) alone for an update. Where files were read from
   * (`uris`) moves with the scan that is kept, never with a read that was dropped meanwhile.
   */
  let limited = false;
  /** Bytes of each file of the kept scan, for the total-bytes limit a patch must honour like a full read. */
  let sizes: ReadonlyMap<string, number> = new Map();
  /** The grammars the current scan routes words to; undefined until a scan has asked for them. */
  let routed: string | undefined;
  const scanOnce = async (
    signal: AbortSignal,
    only?: ReadonlySet<string>,
  ): Promise<
    Result<{
      words: WorkspaceWords;
      uris: ReadonlyMap<string, vscode.Uri>;
      limited: boolean;
      sizes: ReadonlyMap<string, number>;
    }>
  > => {
    const ws = await deps.search.workspace(signal, only);
    const sources = await deps.languages.sourcesResolver();
    const catalog = await deps.catalog();
    routed = routingOf(catalog);
    if (!ws || !sources || catalog.length === 0)
      return {
        ok: false,
        error: { code: "no_project", message: "pick a FieldWorks project first" },
      };
    const defaultProject = deps.defaultProject();
    const r = await workspaceWordforms(ws.files, {
      routing: {
        catalog,
        ...(defaultProject ? { defaultProject } : {}),
        sources: (file) =>
          sources({ path: ws.uris.get(file.path)?.fsPath ?? file.path, text: file.text }),
        segmenterOf: (project) => deps.engineFor(project),
      },
      code: ws.code,
      signal,
      maxWordforms: wordsLimit(),
      omittedFiles: ws.omitted.files + ws.omitted.oversize + ws.omitted.overTotal,
    });
    if (!r.ok) return r;
    if (signal.aborted)
      return { ok: false, error: { code: "cancelled", message: "word scan cancelled" } };
    const o = ws.omitted;
    return {
      ok: true,
      value: {
        words: r.value,
        uris: ws.uris,
        limited: scanIsLimited(o),
        sizes: new Map(ws.files.map((f) => [f.path, Buffer.byteLength(f.text)])),
      },
    };
  };

  /**
   * Reads while PanGloss is not being restarted. A read that a restart cut across (the engines it asked were stopped)
   * is dropped and made again once PanGloss has settled, so a restart never leaves a scan short of words.
   */
  const scanFiles: typeof scanOnce = async (signal, only) => {
    for (let attempt = 0; attempt < MAX_RESTARTED_READS; attempt++) {
      await deps.engine.settled();
      if (signal.aborted) break;
      const epoch = deps.engine.epoch();
      const r = await scanOnce(signal, only);
      if (signal.aborted || deps.engine.epoch() === epoch) return r;
    }
    if (signal.aborted)
      return { ok: false, error: { code: "cancelled", message: "word scan cancelled" } };
    // PanGloss kept restarting: the view says so, and reads again by itself once it has settled.
    void deps.engine.settled().then(() => {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        if (started && controller.view().errorCode === "engine_restarting")
          void controller.refresh();
      }, RETRY_AFTER_RESTARTS_MS);
    });
    return {
      ok: false,
      error: {
        code: "engine_restarting",
        message:
          "PanGloss kept restarting while the words were read. Reading again once it has settled; or click Refresh.",
      },
    };
  };

  const counts = { full: 0, patched: 0 };
  /** Files changed while the view was hidden: nothing is read until it is shown again. */
  let staleHidden = false;
  const readWorkspace = async (signal: AbortSignal): Promise<Result<WorkspaceWords>> => {
    counts.full++;
    const r = await scanFiles(signal);
    if (!r.ok) return r;
    uris = r.value.uris;
    // Anything the limits left out means a patch cannot know what the files it did not read would add.
    limited = r.value.limited;
    sizes = r.value.sizes;
    return { ok: true, value: r.value.words };
  };

  /** A read cut across by a PanGloss restart is made again this many times before the view says it could not read. */
  const MAX_RESTARTED_READS = 3;
  /** After that, the read is tried again this long after PanGloss has settled. */
  const RETRY_AFTER_RESTARTS_MS = 1000;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** More changed files than this: read everything again rather than patch. */
  const MAX_PATCHED_FILES = 25;
  /** The scan kept up to date after saves, renames and deletes: only the changed files are read again. */
  const patchWorkspace = async (
    base: WorkspaceWords,
    fsPaths: ReadonlySet<string>,
    signal: AbortSignal,
  ): Promise<Result<WorkspaceWords>> => {
    const noPatch = (why: string): Result<WorkspaceWords> => ({
      ok: false,
      error: { code: "no_patch", message: why },
    });
    // The file limits cut this scan: which files the limits would keep now is only known by listing everything.
    if (limited) return noPatch("the file limits are in effect");
    counts.patched++;
    const r = await scanFiles(signal, fsPaths);
    if (!r.ok) return r;
    // A full read began meanwhile: its `uris` are newer than anything this patch holds.
    if (signal.aborted) return { ok: false, error: { code: "cancelled", message: "cancelled" } };
    if (r.value.limited) return noPatch("the file limits are in effect");
    const changed = new Set<string>();
    for (const [key, uri] of uris) if (fsPaths.has(uri.fsPath)) changed.add(key);
    for (const p of fsPaths) changed.add(vscode.workspace.asRelativePath(p, true));
    const merged = new Map([...[...uris].filter(([k]) => !changed.has(k)), ...r.value.uris]);
    const mergedSizes = new Map([...sizes].filter(([k]) => !changed.has(k)));
    for (const [k, n] of r.value.sizes) mergedSizes.set(k, n);
    let bytes = 0;
    for (const n of mergedSizes.values()) bytes += n;
    // New files past the count or byte limit would be left out by a full read, so a patch that reads them is not exact.
    if (patchExceedsLimits(merged.size, bytes)) return noPatch("the file limits are reached");
    const words = patchWorkspaceWords(base, r.value.words, changed);
    if (!words) return noPatch("the wordform cap is in effect");
    uris = merged;
    sizes = mergedSizes;
    return { ok: true, value: words };
  };

  async function classifyStamped(
    project: string | undefined,
    words: string[],
    signal: AbortSignal,
  ): Promise<Result<StampedClasses>> {
    if (project === undefined) {
      // No grammar covers these spans, so PanGloss cannot apply a word list to them: another language, unless the word
      // is on the (default-language) word lists, read here.
      const ignored = await ignoredFor([]);
      return {
        ok: true,
        value: {
          classes: new Map(
            words.map((w) => [
              w,
              ignored.has(w.normalize("NFC"))
                ? ({ class: "ignored", bucket: "ignored" } as const)
                : ({ class: "other-language", bucket: "other-language" } as const),
            ]),
          ),
        },
      };
    }
    const spell = await deps.spell.spellEngine(project);
    if (!spell)
      return {
        ok: false,
        error: {
          code: "engine_unavailable",
          message: `no engine for ${deps.names.shared(project)}`,
        },
      };
    const catalog = await deps.catalog();
    const own = catalog.find((c) => c.project === project)?.vernacular ?? [];
    // Installed dictionaries are the contact languages: PanGloss answers `other-language` for a word the grammar
    // rejected and one of them accepts. Which other grammars a serve holds is a start-up matter (`--grammar`), so a
    // sibling project's grammar is not asked here.
    const contact =
      spell.dictionariesAvailable && (await deps.dictionaryFlag())
        ? deps
            .dictionaryTags()
            .filter((tag) => !own.some((t) => t.toLowerCase() === tag.toLowerCase()))
        : [];
    const r = await spell.classify(words, signal, contact, "background");
    if (!r.ok) return r;
    return {
      ok: true,
      value: {
        classes: new Map([...r.value.results].map(([w, c]) => [w, verdictOf(c)])),
        inputsStamp: r.value.inputsStamp,
      },
    };
  }

  const guarded = guardClassify(
    (project, words, signal) => classifyStamped(project, words, signal),
    () => {
      controller.invalidate();
      void controller.refresh();
    },
  );
  const labelOf = (project: string | undefined, name: (p: string) => string) =>
    project ? name(project) : "No grammar for the span's language";
  const reading: Pick<
    WordsControllerDeps,
    "scan" | "generation" | "classify" | "labelOf" | "log" | "engine"
  > = {
    scan: (signal, fresh) => shared.get(readWorkspace, signal, fresh),
    generation: () => shared.generation,
    engine: deps.engine,
    classify: guarded.classify,
    labelOf: (project) => labelOf(project, deps.names.label),
    log: deps.log,
  };
  const controller = new WordsController({
    ...reading,
    changed: () => {
      render();
      treeChanged.fire(undefined);
    },
  });

  /** The word lists of every workspace folder for the default language and each of `tags`, for spans no grammar covers. */
  async function ignoredFor(tags: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const folder of vscode.workspace.workspaceFolders ?? [])
      for (const lang of [undefined, ...tags])
        for (const w of await deps.spell.ignoredWords(folder.uri.fsPath, lang)) out.add(w);
    return out;
  }

  const tree: vscode.TreeDataProvider<Node> = {
    onDidChangeTreeData: treeChanged.event,
    getParent(n) {
      const v = controller.view();
      if (n.kind === "language") return undefined;
      const lang = v.languages.find((l) => l.project === n.project);
      const single =
        visibleLanguages(v.languages, language).length === 1 &&
        (language !== ALL_LANGUAGES || v.languages.length === 1);
      if (n.kind === "group") return single || !lang ? undefined : { kind: "language", view: lang };
      if (n.kind === "word") {
        const group = lang?.groups.find((g) => g.key === n.group);
        return group ? { kind: "group", project: n.project, group } : undefined;
      }
      const group = lang?.groups.find((g) => g.words.some((w) => w.word === n.word));
      const row = group?.words.find((w) => w.word === n.word);
      return group && row ? { kind: "word", project: n.project, group: group.key, row } : undefined;
    },
    getChildren(n) {
      const v = controller.view();
      if (!n) {
        const shown = visibleLanguages(v.languages, language);
        // One language chosen (or only one there): its groups are the top level.
        if (shown.length === 1 && (language !== ALL_LANGUAGES || v.languages.length === 1))
          return (shown[0] as LanguageView).groups.map(
            (group): Node => ({
              kind: "group",
              project: (shown[0] as LanguageView).project,
              group,
            }),
          );
        return shown.map((view): Node => ({ kind: "language", view }));
      }
      if (n.kind === "language")
        return n.view.groups.map(
          (group): Node => ({ kind: "group", project: n.view.project, group }),
        );
      if (n.kind === "group")
        return n.group.words.map(
          (row): Node => ({ kind: "word", project: n.project, group: n.group.key, row }),
        );
      if (n.kind === "word") {
        const found = controller.wordform(n.project, n.row.word);
        const why = whyLines(n.row.verdict, n.row.word).map(
          (line, i): Node => ({
            kind: "why",
            project: n.project,
            word: n.row.word,
            line,
            // The rule's line carries the "Edit policy rule" action.
            ...(i === 1 && policyKeyOf(n.row.verdict.ruleId)
              ? { ruleId: n.row.verdict.ruleId }
              : {}),
          }),
        );
        const places = found
          ? placesOf(found).map(
              (place): Node => ({ kind: "place", project: n.project, word: n.row.word, place }),
            )
          : [];
        return [...why, ...places];
      }
      return [];
    },
    getTreeItem(n) {
      if (n.kind === "why") {
        const item = new vscode.TreeItem(n.line, vscode.TreeItemCollapsibleState.None);
        item.id = `why:${n.project ?? ""}:${n.word}:${n.line}`;
        item.iconPath = new vscode.ThemeIcon(n.ruleId ? "law" : "info");
        item.contextValue = n.ruleId ? "vern.why vern.policyRule" : "vern.why";
        return item;
      }
      if (n.kind === "place") {
        const p = n.place;
        const base = p.path.slice(p.path.lastIndexOf("/") + 1);
        const item = new vscode.TreeItem(
          p.line === undefined ? base : `${base}:${p.line + 1}`,
          vscode.TreeItemCollapsibleState.None,
        );
        item.id = `place:${n.project ?? ""}:${n.word}:${p.path}`;
        item.iconPath = new vscode.ThemeIcon("file");
        item.description = plural(p.count, "token");
        item.tooltip = p.path;
        item.command = {
          command: "vern.words.open",
          title: "Open",
          arguments: [{ path: p.path, occurrence: p.occurrence }],
        };
        return item;
      }
      if (n.kind === "language") {
        const item = new vscode.TreeItem(n.view.label, vscode.TreeItemCollapsibleState.Expanded);
        item.id = `lang:${n.view.project ?? ""}`;
        item.iconPath = new vscode.ThemeIcon("globe");
        item.description = plural(
          n.view.groups.reduce((a, g) => a + g.words.length, 0),
          "word",
        );
        return item;
      }
      if (n.kind === "group") {
        const item = new vscode.TreeItem(
          GROUP_LABEL[n.group.key],
          n.group.words.length === 0
            ? vscode.TreeItemCollapsibleState.None
            : n.group.key === "unknown"
              ? vscode.TreeItemCollapsibleState.Expanded
              : vscode.TreeItemCollapsibleState.Collapsed,
        );
        item.id = `group:${n.project ?? ""}:${n.group.key}`;
        item.iconPath = new vscode.ThemeIcon(GROUP_ICON[n.group.key]);
        item.contextValue = "vern.group";
        item.description = groupDescription(n.group, {
          reasonFiltered: controller.bucket !== undefined,
        });
        // The words per bucket, as PanGloss put them (vern#540); the Filter by Reason button shows only one.
        if (n.group.buckets.length > 0) item.tooltip = bucketSummary(n.group.buckets);
        return item;
      }
      const item = new vscode.TreeItem(n.row.word, vscode.TreeItemCollapsibleState.Collapsed);
      item.id = `word:${n.project ?? ""}:${n.group}:${n.row.word}`;
      const note = bucketNote(n.row.verdict);
      const counts = `${n.row.count} in ${plural(n.row.files, "file")}`;
      item.description = note ? `${note} \u00b7 ${counts}` : counts;
      item.tooltip = `${n.row.word}: ${plural(n.row.count, "occurrence")} in ${plural(n.row.files, "file")}`;
      item.contextValue = rowFlags(n.project, n.group, n.row.verdict);
      return item;
    },
  };

  const treeView = vscode.window.createTreeView<Node>(WORDS_VIEW, {
    treeDataProvider: tree,
    showCollapseAll: true,
    canSelectMany: true,
  });

  const spellOn = () =>
    vscode.workspace.getConfiguration("vern").get<boolean>("spell.enabled") !== false;

  /** The view's message line, the one place for the known share, the language and the filter (#378): progress and any error too; an invalid regex is shown here, never thrown. */
  function render(): void {
    const v = controller.view();
    const shown = visibleLanguages(v.languages, language);
    const name = language !== ALL_LANGUAGES && shown.length === 1 ? shown[0]?.label : undefined;
    const lead = messageLead(
      shareLabel(v, !spellOn()),
      name,
      [filterLabel(filter), v.bucket].filter(Boolean).join(", ") || undefined,
    );
    const say = (rest: string) => (lead ? `${lead}. ${rest}` : rest);
    treeView.message = v.error
      ? `Error: ${v.error}`
      : v.status === "scanning"
        ? "Reading the workspace..."
        : v.status === "checking"
          ? "Checking words..."
          : v.status === "idle"
            ? "Not read yet."
            : v.languages.length === 0 && !v.coverage?.words.total && v.unreadable === 0
              ? say("No words found.")
              : v.coverage
                ? say(coverageMessage(v.coverage, v.truncated, v.unreadable))
                : undefined;
    void vscode.commands.executeCommand(
      "setContext",
      "vern.words.filtered",
      filter.text !== "" || v.bucket !== undefined,
    );
  }

  const apply = () => controller.setFilter(filterPattern(filter));

  /** Opens a place of the tree: the word's own span when the scan kept it, else the file's start. */
  async function open(arg: { path: string; occurrence?: Occurrence }): Promise<void> {
    const uri = uris.get(arg.path);
    if (!uri) return;
    const o = arg.occurrence;
    await openPlace(
      deps.editors,
      uri,
      o ? new vscode.Range(o.line, o.column, o.line, o.column + (o.end - o.start)) : undefined,
    );
  }

  /** A batch write fires onIgnoreChanged synchronously per word; coalesce into one reclassify pass (#570). */
  let disposed = false;
  const pendingReclassify = new Set<string>();
  let reclassifyQueued = false;

  /** A quick fix from the tree: the same commands the squiggle's lightbulb runs, on one of the word's files. */
  async function decide(node: Node | undefined, command: string): Promise<boolean> {
    if (node?.kind !== "word" || !node.project) return false;
    const found = controller.wordform(node.project, node.row.word);
    const path = found ? [...found.perFile.keys()][0] : undefined;
    const uri = path ? uris.get(path) : undefined;
    if (!uri) return false;
    const lang = (await deps.catalog()).find((c) => c.project === node.project)?.vernacular[0];
    const ok = await vscode.commands.executeCommand<boolean>(command, uri, lang, node.row.word);
    return ok === true;
  }

  /** Lists the selected words for confirmation, all pre-ticked, matching Add Root's checklist (#541, #570). */
  function confirmDecision(
    items: readonly DecisionItem[],
    decision: WordDecision,
    leftOut: number,
  ): Promise<DecisionItem[] | undefined> {
    const notes = leftOutNotes(0, leftOut);
    const multiProject = new Set(items.map((i) => i.project)).size > 1;
    return new Promise((resolve) => {
      const pick = vscode.window.createQuickPick<vscode.QuickPickItem & { item: DecisionItem }>();
      const title = (n: number) =>
        [
          decision === "accepted"
            ? `Vern: mark ${plural(n, "word")} as fine`
            : `Vern: ignore ${plural(n, "word")}`,
          ...notes,
        ].join("; ");
      pick.title = title(items.length);
      pick.placeholder =
        decision === "accepted"
          ? "Untick to leave out. Enter marks as fine, Escape cancels."
          : "Untick to leave out. Enter ignores, Escape cancels.";
      pick.canSelectMany = true;
      pick.ignoreFocusOut = true;
      pick.items = items.map((item) => ({
        label: item.word,
        ...(multiProject ? { description: deps.names.label(item.project) } : {}),
        item,
      }));
      pick.selectedItems = pick.items;
      let done = false;
      const finish = (v: DecisionItem[] | undefined) => {
        if (done) return;
        done = true;
        pick.dispose();
        resolve(v);
      };
      pick.onDidChangeSelection((s) => {
        pick.title = title(s.length);
      });
      pick.onDidAccept(() => finish(pick.selectedItems.map((i) => i.item)));
      pick.onDidHide(() => finish(undefined));
      pick.show();
    });
  }

  /** Ignore Word or This word is fine for one row (fast path) or many rows (checklist, one write per language) (#570). */
  async function decideMany(
    n: Node | undefined,
    selection: Node[] | undefined,
    decision: WordDecision,
  ): Promise<DecisionOutcome | undefined> {
    const nodes = selection?.length ? selection : n ? [n] : [];
    const { rows, leftOut } = unknownRows(nodes);
    if (rows.length === 0) return undefined;
    const catalog = await deps.catalog();
    const langOf = (project: string) => catalog.find((c) => c.project === project)?.vernacular[0];
    const items = dedupeDecisionItems(rows, langOf);
    const one = items[0];
    if (items.length === 1 && one) {
      const targetNode = nodes.find(
        (x): x is Extract<Node, { kind: "word" }> =>
          x.kind === "word" && x.project === one.project && x.row.word === one.word,
      );
      const command = decision === "accepted" ? "vern.spell.addWord" : "vern.spell.ignoreWord";
      const ran = await decide(targetNode, command);
      if (ran && leftOut > 0 && vscode.workspace.workspaceFolders?.[0]?.uri.fsPath) {
        const verb = decision === "accepted" ? "marked" : "ignored";
        const suffix = decision === "accepted" ? " as fine" : "";
        void vscode.window.showInformationMessage(
          `Vern: ${verb} "${one.word}"${suffix}; ${leftOutNotes(0, leftOut).join("; ")}.`,
        );
      }
      return undefined;
    }
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) {
      if (decision === "accepted") {
        const open = "Open Folder";
        const pick = await vscode.window.showWarningMessage(`Vern: ${OPEN_A_FOLDER}`, open);
        if (pick === open)
          await vscode.commands.executeCommand("workbench.action.files.openFolder");
      } else {
        void vscode.window.showWarningMessage(
          "Vern: open a workspace folder to keep ignored words (File > Open Folder), then try again.",
        );
      }
      return undefined;
    }
    const picked = await confirmDecision(items, decision, leftOut);
    if (!picked || picked.length === 0) return undefined;
    const groups = groupByLanguage(picked);
    const write = decision === "accepted" ? deps.spell.addWords : deps.spell.ignoreWords;
    let written = 0;
    const failed: string[] = [];
    for (const g of groups) {
      const ok = await write(root, g.lang, g.words);
      if (ok) written += g.words.length;
      else failed.push(g.lang ?? "default");
    }
    const message = decisionSummary(decision, written, picked.length, failed);
    void (
      failed.length > 0 ? vscode.window.showWarningMessage : vscode.window.showInformationMessage
    )(message);
    return { written, total: picked.length, failed };
  }

  let started = false;
  const ensureStarted = () => {
    if (started || controller.view().status !== "idle" || !deps.chosen()) return;
    started = true;
    void controller.refresh();
  };

  // Edits to the files the scan read make it stale: every view and the report read again at their next use.
  const invalidated = new vscode.EventEmitter<void>();
  const invalidator = new ScanInvalidator({
    known: () => [...uris.values()].map((u) => u.fsPath),
    invalidate(fsPaths, all, verdicts) {
      const filesChanged = all || fsPaths.size > 0;
      // A hidden view reads nothing: the scan is dropped if files changed (the Root finder and the report read again at
      // their next use) and the view catches up when it is shown.
      if (started && !treeView.visible) {
        if (filesChanged) shared.reset();
        // What the view shows is out of date and nobody sees it: it says so (not read yet) until it is shown again.
        pendingReclassify.clear();
        controller.invalidate();
        staleHidden = true;
        if (filesChanged) invalidated.fire();
        return;
      }
      if (!filesChanged) {
        if (started) void reclassifyAll();
        return;
      }
      if (verdicts) guarded.forget();
      const patched =
        !all &&
        fsPaths.size <= MAX_PATCHED_FILES &&
        shared.patch((base, signal) => patchWorkspace(base, fsPaths, signal), readWorkspace);
      if (!patched) shared.reset();
      invalidated.fire();
      // The reset above already dropped the scan: a refresh that asked for a fresh read would drop the one the Root
      // finder just began for the same event, and a burst would be read twice. `load` joins whichever read is current.
      // `load` also forgets the verdicts, which a patch with new roots must not keep.
      if (started) void (patched && !verdicts ? apply() : controller.load());
    },
  });
  /** Classifies every word again over the scan in hand (or in flight): no file is read for it. */
  function reclassifyAll(): Promise<void> {
    guarded.forget();
    return controller.load();
  }

  /**
   * The scan never reads Vern's own files (vern#565), but new roots change which words parse. Called from `rootsOnDisk`
   * (#697) so a burst is one update and a hidden view waits until it is shown; no file is read for it.
   */
  function rootsChanged(): void {
    if (!started) return;
    // Forgotten now, not only after the quiet second: a stamp that moves meanwhile must not start a full read.
    guarded.forget();
    invalidator.verdicts();
  }

  /**
   * A file or folder appeared (or moved here): a file the scan would read is added; a folder, even an empty one, means
   * read everything after the quiet second, for it may hold folders and files that raised no events of their own.
   */
  async function appeared(uri: vscode.Uri): Promise<void> {
    if (deps.search.isScanned(uri)) return invalidator.created(uri.fsPath);
    try {
      if (
        deps.search.isScanned(uri, true) &&
        ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) !== 0
      )
        invalidator.everything();
    } catch {
      // Gone again: nothing to read.
    }
  }

  /**
   * A file or folder went away: while idle, `uris` already holds every scanned file, so `touch` drops any
   * trailing child event or non-text/empty path that the scan never read; while a read is in flight, defer `touch`
   * until the scan commits `uris` so newly-seen deletes are checked without aborting on non-text/unknown deletes.
   */
  function deleted(uri: vscode.Uri): void {
    if (!started) return;
    if (shared.inFlight) pendingDeletes.add(uri.fsPath);
    else invalidator.touch([uri.fsPath]);
  }

  /**
   * Files changed outside VS Code (a `git checkout`, a terminal, a file manager) raise no VS Code file events: this
   * watcher feeds the same invalidator, so a burst of them is one update. It covers what the scan covers (the same
   * `isScanned` test, so the same excluded folders and file types). It exists only while a project is chosen: it
   * starts and stops with `ProjectScoped`, and since files changed while nothing watched, the first read after a
   * start is a whole one. Roots files are watched once by `rootsOnDisk` (`extension.ts`), not here (#697).
   */
  function watchFiles(): vscode.Disposable {
    shared.reset();
    controller.invalidate();
    started = false;
    if (treeView.visible) ensureStarted();
    const watcher = vscode.workspace.createFileSystemWatcher("**/*");
    const changedOnDisk = (uri: vscode.Uri) => {
      if (started && deps.search.isScanned(uri)) invalidator.created(uri.fsPath);
    };
    const subs = [
      watcher,
      watcher.onDidChange(changedOnDisk),
      watcher.onDidCreate((uri) => {
        if (started) void appeared(uri);
      }),
      watcher.onDidDelete(deleted),
    ];
    return {
      dispose: () => {
        for (const d of subs.reverse()) d.dispose();
        // The project is lost: a read in flight is stopped, and nothing reads again until a project is chosen.
        clearTimeout(retryTimer);
        pendingDeletes.clear();
        pendingReclassify.clear();
        shared.reset();
        controller.invalidate();
        started = false;
      },
    };
  }

  /** The words in hand were read for other projects: drop them, and read again now only for a view that is shown. */
  const readAgain = () => {
    pendingReclassify.clear();
    shared.reset();
    controller.invalidate();
    routed = undefined;
    started = false;
    staleHidden = false;
    if (treeView.visible) ensureStarted();
  };

  /**
   * Reads again when the open grammars route words differently than the scan in hand did. Doing it twice is doing it
   * once, so each view that follows the grammars calls it before it reads, in whatever order they hear of them.
   */
  const follow = (catalog: readonly CatalogProject[]) => {
    if (routed !== undefined && routingOf(catalog) !== routed) readAgain();
  };

  context.subscriptions.push(
    treeView,
    treeChanged,
    invalidated,
    {
      dispose: () => {
        disposed = true;
        pendingReclassify.clear();
        invalidator.dispose();
      },
    },
    vscode.workspace.onDidSaveTextDocument((d) => invalidator.touch([d.uri.fsPath])),
    // A revert (or undo to the saved text) makes the editor's text the disk copy again without a save or a close.
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (
        started &&
        e.contentChanges.length > 0 &&
        !e.document.isDirty &&
        e.document.uri.scheme === "file"
      )
        invalidator.touch([e.document.uri.fsPath]);
    }),
    // An open document's text stands in for its file (unsaved edits, or a file deleted while open): when it closes,
    // the file is read as it is on disk.
    vscode.workspace.onDidCloseTextDocument((d) => {
      if (started && d.uri.scheme === "file") invalidator.touch([d.uri.fsPath]);
    }),
    vscode.workspace.onDidDeleteFiles((e) => {
      for (const u of e.files) deleted(u);
    }),
    vscode.workspace.onDidRenameFiles((e) => {
      for (const f of e.files) {
        deleted(f.oldUri);
        if (started) void appeared(f.newUri);
      }
    }),
    vscode.workspace.onDidCreateFiles((e) => {
      for (const f of e.files) void appeared(f);
    }),
    { dispose: () => clearTimeout(retryTimer) },
    { dispose: () => shared.reset() },
    { dispose: () => controller.dispose() },
    // Nothing is read until the view is first shown: a scan reads every file and may start serves.
    treeView.onDidChangeVisibility((e) => {
      if (!e.visible) return;
      if (staleHidden) {
        staleHidden = false;
        started = true;
        // Not `refresh`: a scan is dropped when its files change, so what is still in hand needs no second read.
        void controller.load();
      } else ensureStarted();
    }),
    deps.onProjectEvent((e) => {
      if (e.kind === "opened") {
        if (e.oldCopy !== undefined && e.oldCopy === e.newCopy) return;
        readAgain();
        return;
      }
      if (e.kind === "reloaded" || e.kind === "closed") {
        readAgain();
        return;
      }
      // A view nobody opened has read nothing, so it asks for nothing here either.
      if (routed === undefined) return;
      // A project of the same name may have come or gone: the groups are named again (#677).
      render();
      treeChanged.fire(undefined);
      follow(e.set.catalog);
    }),
    deps.spell.onIgnoreChanged((word) => {
      // One word on a list moves the stamp but alters no other word's class: the next stamp is adopted.
      guarded.forget();
      if (!started || disposed) return;
      pendingReclassify.add(word);
      if (reclassifyQueued) return;
      reclassifyQueued = true;
      queueMicrotask(() => {
        reclassifyQueued = false;
        const words = [...pendingReclassify];
        pendingReclassify.clear();
        if (!disposed && started && words.length > 0) void controller.reclassify(words);
      });
    }),
    vscode.commands.registerCommand("vern.words.refresh", () => {
      started = true;
      return controller.refresh();
    }),
    vscode.commands.registerCommand("vern.words.filter", async (arg?: Partial<WordsFilter>) => {
      const next = arg ? { ...filter, ...arg } : await askFilter(filter);
      if (!next) return;
      filter = next;
      started = true;
      await apply();
    }),
    vscode.commands.registerCommand("vern.words.clearFilter", () => {
      filter = { ...filter, text: "" };
      controller.setBucket(undefined);
      started = true;
      return apply();
    }),
    vscode.commands.registerCommand(
      "vern.words.bucket",
      async (arg?: { bucket?: string | null }) => {
        const shown = visibleLanguages(controller.view().languages, language);
        let pick: string | null | undefined = arg?.bucket;
        if (pick === undefined) {
          const now = controller.bucket;
          const still = ["scanning", "checking"].includes(controller.view().status);
          const choice = await vscode.window.showQuickPick(
            bucketChoices(bucketTotals(shown), now, still),
            { title: "Vern: Filter Words by Reason", placeHolder: "Show the words of one reason" },
          );
          if (!choice) return;
          pick = choice.bucket;
        }
        started = true;
        controller.setBucket(pick ?? undefined);
      },
    ),
    vscode.commands.registerCommand("vern.words.copy", async (n?: Node) => {
      const row = n?.kind === "word" ? n.row : undefined;
      const found =
        row ??
        (n?.kind === "why"
          ? controller
              .view()
              .languages.find((l) => l.project === n.project)
              ?.groups.flatMap((g) => g.words)
              .find((w) => w.word === n.word)
          : undefined);
      if (!found) return;
      await vscode.env.clipboard.writeText(copyText(found.word, found, found.verdict));
    }),
    // Copy the shown words from any group (or all shown words) as TSV with header and optional places (#545, #556, #557).
    vscode.commands.registerCommand(
      "vern.words.copyReason",
      async (arg?: Node | { includePlaces?: boolean }): Promise<string | undefined> => {
        const isGroup = arg !== undefined && "kind" in arg && arg.kind === "group";
        const entries = isGroup
          ? arg.group.words.map((row) => ({ project: arg.project, row }))
          : visibleLanguages(controller.view().languages, language).flatMap((l) =>
              l.groups.flatMap((g) => g.words.map((row) => ({ project: l.project, row }))),
            );
        if (entries.length === 0) {
          void vscode.window.showInformationMessage(
            "Vern: no words are shown; nothing was copied.",
          );
          return undefined;
        }
        let includePlaces: boolean;
        if (arg !== undefined && "includePlaces" in arg && typeof arg.includePlaces === "boolean") {
          includePlaces = arg.includePlaces;
        } else {
          const choice = await vscode.window.showQuickPick(
            [
              {
                label: "Words and counts",
                description: "TSV with header: word, reason, bucket, rule id, tokens",
                includePlaces: false,
              },
              {
                label: "Words, counts, and places",
                description: "Adds file:line places for each word",
                includePlaces: true,
              },
            ],
            {
              title: `Vern: Copy ${plural(entries.length, "word")}`,
              placeHolder: "Choose columns to copy as TSV",
            },
          );
          if (!choice) return undefined;
          includePlaces = choice.includePlaces;
        }
        const rows = entries.map(({ project, row }) => ({
          ...row,
          ...(includePlaces
            ? { places: formatPlaces(controller.wordform(project, row.word)) }
            : {}),
        }));
        const text = copyReasonList(rows, { includePlaces });
        await vscode.env.clipboard.writeText(text);
        const reasonSuffix = !isGroup && controller.bucket !== undefined ? " of one reason" : "";
        const placesSuffix = includePlaces ? " with places" : "";
        void vscode.window.showInformationMessage(
          `Vern: copied ${plural(rows.length, "word")}${reasonSuffix}${placesSuffix}.`,
        );
        return text;
      },
    ),
    vscode.commands.registerCommand("vern.words.language", async (arg?: { key?: string }) => {
      const choices = languageChoices(controller.view().languages, language);
      const key =
        arg?.key ??
        (
          await vscode.window.showQuickPick(
            choices.map((c) => ({ ...c, label: `${c.picked ? "$(check) " : ""}${c.label}` })),
            { title: "Vern: Words Language", placeHolder: "Show the words of one language" },
          )
        )?.key;
      if (key === undefined) return;
      language = key;
      render();
      treeChanged.fire(undefined);
    }),
    vscode.commands.registerCommand("vern.words.open", open),
    // Opens a word in the tree, showing the files it is in (the walkthrough's picture, and "reveal" for a test).
    vscode.commands.registerCommand(
      "vern.words.reveal",
      async (arg: { project?: string; word: string }) => {
        const lang = controller.view().languages.find((l) => l.project === arg.project);
        for (const group of lang?.groups ?? []) {
          const row = group.words.find((w) => w.word === arg.word);
          if (row)
            return treeView.reveal(
              { kind: "word", project: arg.project, group: group.key, row },
              { select: true, focus: true, expand: true },
            );
        }
      },
    ),
    vscode.commands.registerCommand("vern.words.addWord", (n?: Node, selection?: Node[]) =>
      decideMany(n, selection, "accepted"),
    ),
    vscode.commands.registerCommand("vern.words.ignoreWord", (n?: Node, selection?: Node[]) =>
      decideMany(n, selection, "ignored"),
    ),
    // VS Code passes the clicked row and, when it is part of a selection, every selected row.
    vscode.commands.registerCommand("vern.words.addRoot", async (n?: Node, selection?: Node[]) => {
      const nodes = selection?.length ? selection : n ? [n] : [];
      const { rows, leftOut } = unknownRows(nodes);
      const first = rows[0];
      if (!first) return undefined;
      if (rows.length > 1) return deps.addRoots(rows, leftOut);
      return vscode.commands.executeCommand("vern.addRoot", {
        stem: first.word,
        project: first.project,
        ...(leftOut > 0 ? { leftOut } : {}),
      });
    }),
    // Changes a wrong-script word to the word PanGloss gave as its fix, in every file the scan found it in, after a preview
    // of the places (vern#538). With no fix in the verdict there is nothing to do. Returns the outcome for tests.
    vscode.commands.registerCommand("vern.words.fixScript", async (n?: Node) => {
      if (n?.kind !== "word") return undefined;
      const replacement = scriptFixOf(n.row.verdict);
      const found = controller.wordform(n.project, n.row.word);
      if (!replacement || replacement === n.row.word || !found) return undefined;
      const rescan = async (paths: readonly string[]): Promise<RescanResult | undefined> => {
        const only = new Set(
          paths.flatMap((p) => {
            const u = uris.get(p);
            return u ? [u.fsPath] : [];
          }),
        );
        if (only.size === 0) return undefined;
        const ws = await deps.search.workspace(new AbortController().signal, only);
        const sources = await deps.languages.sourcesResolver();
        const catalog = await deps.catalog();
        if (!ws || ws.files.length === 0 || !sources || catalog.length === 0) return undefined;
        const defaultProject = deps.defaultProject();
        const r = await workspaceWordforms(ws.files, {
          routing: {
            catalog,
            ...(defaultProject ? { defaultProject } : {}),
            sources: (file) =>
              sources({ path: ws.uris.get(file.path)?.fsPath ?? file.path, text: file.text }),
            segmenterOf: (project) => deps.engineFor(project),
          },
          code: ws.code,
          maxWordforms: Number.POSITIVE_INFINITY,
          maxOccurrences: Number.POSITIVE_INFINITY,
        });
        if (!r.ok) return undefined;
        const failed = new Set([...r.value.skipped, ...r.value.readErrors.map((e) => e.path)]);
        const scanned = new Set(ws.files.map((f) => f.path).filter((p) => !failed.has(p)));
        if (scanned.size === 0) return undefined;
        return {
          occurrences:
            r.value.groups.find((g) => g.project === n.project)?.wordforms.get(n.row.word)
              ?.occurrences ?? [],
          scanned,
        };
      };
      const outcome = await applyScriptFix(
        planFix(n.row.word, replacement, found, fixChangesText(n.row.verdict)),
        (p) => uris.get(p),
        undefined,
        rescan,
      );
      if (!outcome.cancelled)
        void vscode.window.showInformationMessage(
          outcome.changed === 0
            ? "Vern: nothing was changed: the places are no longer that word, have unsaved edits, or are not text files."
            : `Vern: changed ${plural(outcome.changed, "place")} in ${plural(outcome.files, "file")} to \u201c${replacement}\u201d. ${outcome.files === 1 ? "The file is" : "The files are"} not saved: the Words view updates when you save, and Undo in a file reverts it there.${outcome.skipped > 0 ? ` ${plural(outcome.skipped, "place")} left alone.` : ""}`,
        );
      return outcome;
    }),
    // Opens the Text Policy picker on the switch of the rule that made the word a non-word.
    vscode.commands.registerCommand("vern.words.editPolicyRule", (n?: Node) => {
      const ruleId =
        n?.kind === "word" ? n.row.verdict.ruleId : n?.kind === "why" ? n.ruleId : undefined;
      const key = policyKeyOf(ruleId);
      return key ? vscode.commands.executeCommand(TEXT_POLICY_COMMAND, { key }) : undefined;
    }),
  );
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vern.spell.enabled")) render();
    }),
  );
  render();
  return {
    controller,
    message: () => treeView.message,
    async recheck() {
      // A view nobody opened has nothing to read again.
      if (!started) return;
      await reclassifyAll();
    },
    rootsChanged,
    selected: () => treeView.selection.flatMap((n) => (n.kind === "word" ? [n.row.word] : [])),
    scanStale: (stamp) => stamp.generation !== shared.generation,
    async provenance() {
      const cfg = vscode.workspace.getConfiguration("vern");
      const projects: ProvenanceProject[] = [];
      for (const c of await deps.catalog()) {
        const engine = deps.loadedEngine(c.project);
        // Only a loaded project has checked words; the others are left out.
        if (!engine) continue;
        const lists: ProvenanceProject["lists"] = [];
        const lang = c.vernacular[0];
        if (lang)
          for (const folder of vscode.workspace.workspaceFolders ?? []) {
            const roots = readRoots(folder.uri.fsPath, lang);
            lists.push({
              folder: folder.name,
              lang,
              listed: (await deps.spell.ignoredWords(folder.uri.fsPath, lang)).size,
              stems: roots.ok ? (roots.value?.entries.length ?? 0) : undefined,
            });
          }
        projects.push({ name: deps.names.shared(c.project), state: engine.state, lists });
      }
      return provenanceOf({
        projects,
        limits: {
          wordforms: wordsLimit(),
          files: cfg.get<number>("search.maxFiles") ?? DEFAULT_SEARCH_LIMITS.maxFiles,
          fileSizeMB:
            cfg.get<number>("search.maxFileSizeMB") ?? DEFAULT_SEARCH_LIMITS.maxFileBytes / 1e6,
        },
      });
    },
    onScanInvalidated: invalidated.event,
    follow,
    watchFiles,
    scanCounts: () => ({
      ...counts,
      staleHidden,
      // No scan is in flight, no changed/deleted path is waiting, and the view has finished what it was doing.
      settled:
        !shared.inFlight &&
        pendingDeletes.size === 0 &&
        !invalidator.pending &&
        ["done", "error", "idle"].includes(controller.view().status),
    }),
    createController: (changed) => new WordsController({ ...reading, changed }),
    reportController(scope, changed, stamp) {
      const keep =
        scope.kind === "workspace"
          ? undefined
          : (path: string) => {
              const uri = uris.get(path);
              return uri !== undefined && inScope(scope, uri.fsPath);
            };
      return new WordsController({
        ...reading,
        // A report leaves the window.
        labelOf: (project) => labelOf(project, deps.names.shared),
        scan: scopedScan(shared, readWorkspace, keep, stamp),
        changed,
      });
    },
    async filesIn(scope, signal) {
      const ws = await deps.search.workspace(signal);
      if (!ws) return undefined;
      const files = ws.files.filter((f) => {
        const uri = ws.uris.get(f.path);
        return uri !== undefined && inScope(scope, uri.fsPath);
      });
      return { files, uris: ws.uris };
    },
  };
}
