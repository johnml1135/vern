import type {
  FeatureAbbreviations,
  GenerateMsaClass,
  GenerateOutcome,
  LexiconMorphemeKind,
  LexiconSearchOutcome,
  Occurrence,
  TemplatesOutcome,
  WordAnalysis,
  WorkspaceOutcome,
} from "@vern/engine";
import type { Entry, WsInfo } from "@vern/fieldworks/types";

/** One word of a selection: light results carry only a status, full ones the morphs. */
export interface SelectionItem {
  word: string;
  analysis: WordAnalysis;
  /** The project whose grammar analysed it (the same spelling in two languages is two items); absent: the open project. */
  project?: string;
}

/** What the list needs to draw one project's words: its display name and writing systems. */
export interface SelectionProject {
  name: string;
  ws: WsInfo[];
  /** The project is no longer open: the list marks it and draws its words plainly. */
  closed?: boolean;
}

export interface SelectionState {
  items: SelectionItem[];
  /** Per project (key: `SelectionItem.project`, "" for the open project). A missing entry draws with the panel's own `ws`. */
  projects?: Record<string, SelectionProject>;
  /** `full` for up to 50 unique words, `light` (status dots only) beyond that. */
  mode: "full" | "light";
  /** A text selection, or a whole document (always `light`, L1). */
  scope?: "selection" | "document";
  done: number;
  total: number;
  /** PanGloss took other Added stems after this list was analyzed. */
  stemsChanged?: true;
  /** Words in the selection or document skipped because they carry no language (#680). */
  skippedNoLanguage?: number;
}

/** A stem the person added, as the roots file holds it now. */
export interface AddedStem {
  stem: string;
  gloss: string;
  /** Its word classes, as the file labels them. */
  classes: string[];
  /** The roots file, from the workspace folder. */
  file: string;
}

/** Everything the analysis panel draws, as plain JSON. */
export interface PanelState {
  /** Project name, for `silfw:` links. */
  project?: string;
  ws: WsInfo[];
  /** The shown word's entries' FLEx headwords by entry guid (markers, homograph number), from the project index. */
  headwords?: Record<string, string>;
  /** The shown word's Added stems by their id; one no longer in the roots file is absent. */
  addedStems?: Record<string, AddedStem>;
  /** The file of added words, when the analysis is built on it and it cannot be read. */
  addedStemsUnreadable?: string;
  /** The word being shown, in full detail. */
  analysis?: WordAnalysis;
  selection?: SelectionState;
  busy?: boolean;
  /** An engine or project problem, shown instead of an analysis. */
  message?: string;
}

/** Typed RPC between a webview and its host. Types only: every host reuses them. */
export interface Api {
  /** The state the host last computed for this panel. */
  "analysis.current": { params: undefined; result: PanelState };
  /** Entry for a morph click; the host reads it from the project index. */
  "entry.get": { params: { id: string }; result: Entry | undefined };
  /** Copy a `silfw:` link to the clipboard; the host owns the clipboard. */
  "link.copy": { params: { link: string }; result: null };
  /** Open the roots file that holds the added words, for the shown word's project. */
  "stems.edit": { params: undefined; result: null };
  /** Edit one added stem in place through the stem form, for the shown word's project (#714). */
  "stems.update": { params: { id: string }; result: null };
  /** Remove one added stem from the roots file (with Undo), for the shown word's project (#714). */
  "stems.remove": { params: { id: string }; result: null };
  /** Show one word of a selection in full. */
  "analysis.show": { params: { word: string; project?: string }; result: null };
  /** What the search view shows now. */
  "search.current": { params: undefined; result: SearchState };
  /** Start a search from the query text; a running one is cancelled first. The host posts `vern.changed` as the state moves. */
  "search.run": { params: { query: string }; result: null };
  /** Where the next search looks: the whole workspace, the folder of the active editor's file, or a folder the person picks. */
  "search.scope": { params: { kind: "workspace" | "current" | "pick" }; result: null };
  /**
   * Stop the running search. Before the parses begin the state becomes `cancelled`; while the survivors are being
   * parsed it ends with what was parsed (`outcome.confirm.stopped`).
   */
  "search.cancel": { params: undefined; result: null };
  /** Every listed hit of the finished search: copied to the clipboard as TSV, or saved as CSV through a file dialog (#227). */
  "search.export": { params: { action: "copy-tsv" | "save-csv" }; result: null };
  /**
   * Trace the hits whose rows are on screen (#284): a search settles every survivor untraced, so a confirmed hit
   * (`untraced` set) has no morph line until a row shows it. The host fills in the `analyses` and posts `vern.changed`.
   * Only a finished search is traced; hits are named by wordform and project.
   */
  "search.trace": {
    params: { hits: { wordform: string; project?: string }[] };
    result: null;
  };
  /** The morpheme picker: text queries use PanGloss `lexiconSearch` (at most `ENTRY_CHOICE_LIMIT`); `id` hydrates an entry/MSA from `ProjectIndex` / `suppliedLexicon`; `sample` returns up to `ENTRY_CHOICE_LIMIT` example entries with a category and a meaning (#297), using an already-ready engine's `lexiconSearch` (`kind: "root"`) when available or `ProjectIndex` otherwise. `null` when no project lexicon is loaded; `[]` when nothing matches. */
  "search.entries": {
    params: { text: string } | { id: string } | { sample: true };
    result: EntryChoice[] | null;
  };
  /** Find a Morpheme picker search backed by PanGloss `lexiconSearch`. */
  "search.morphemes": {
    params: MorphemeSearchParams;
    result: MorphemeSearchReply;
  };
  /** What the Root finder shows now. */
  "roots.current": { params: undefined; result: RootFinderState };
  /** A new filter (and optionally another language): cancels a run in flight, clears the rows and recounts the matching words. */
  "roots.filter": {
    params: { pattern: string; caseInsensitive: boolean; project?: string };
    result: null;
  };
  /** Ask PanGloss for roots for the matching words; a running one is cancelled first. The host posts `vern.changed` as rows arrive. */
  "roots.run": { params: undefined; result: null };
  "roots.cancel": { params: undefined; result: null };
  /** Write the rows as Added stems (`edit` changes a row's stem, class or gloss first), then re-check their words. */
  "roots.accept": { params: { project: string; items: RootAcceptItem[] }; result: null };
  /** Hide rows for this session. */
  "roots.reject": { params: { project: string; keys: string[] }; result: null };
  /** Put every word of these rows on the ignore list. */
  "roots.ignore": { params: { project: string; keys: string[] }; result: null };
  /** Reveal an occurrence in an editor. */
  "occurrence.open": { params: { occurrence: Occurrence }; result: null };
  /** Current Build a Word state. */
  "buildWord.current": { params: undefined; result: BuildWordState };
  /** Set (or clear) the root morpheme and regenerate. */
  "buildWord.setRoot": { params: { root: BuildWordMorpheme | undefined }; result: null };
  /** Replace the ordered affix chips and regenerate. */
  "buildWord.setAffixes": { params: { affixes: BuildWordMorpheme[] }; result: null };
  /** Copy generated word text to the host clipboard. */
  "buildWord.copy": { params: { text: string }; result: null };
  /** Focus Morpheme Search and run the built morpheme query (or surface). */
  "buildWord.search": { params: { query: string }; result: null };
  /** Webview mounted and ready for initial `interlinear.doc` / `interlinear.glosses` pushes. */
  "interlinear.ready": { params: undefined; result: null };
  /** Apply a UTF-16 range edit to the underlying TextDocument if `version` still matches. */
  "interlinear.edit": {
    params: { version: number; start: number; end: number; text: string };
    result: boolean;
  };
  /** Change the interlinear sub-row display mode (`glosses` | `morphemes` | `both`). */
  "interlinear.setMode": { params: { mode: InterlinearMode }; result: null };
  /** Switch the active interlinear editor back to VS Code's default plain-text editor. */
  "interlinear.close": { params: undefined; result: null };
  /** Report the currently visible line range so the host prioritizes glossing on-screen lines. */
  "interlinear.visibleLines": {
    params: { startLine: number; endLine: number };
    result: null;
  };
}

/** Sub-row display mode for the inline interlinear editor (#767). */
export type InterlinearMode = "glosses" | "morphemes" | "both";

/** One parsed morpheme/gloss reading derived from PanGloss via `glossTiersOf`. */
export interface InterlinearReading {
  morph: string;
  gloss: string;
  gram?: string;
  guessed?: boolean;
}

/** Gloss status for a single `(project, lang, word)` key in the interlinear editor. */
export interface InterlinearWordState {
  state: "loading" | "unknown" | "parsed" | "error";
  readings: readonly InterlinearReading[];
  error?: string;
}

/** One routed vernacular word span inside the interlinear document (exact UTF-16 offsets). */
export interface InterlinearSpan {
  start: number;
  end: number;
  text: string;
  project: string;
  lang?: string;
  key: string;
}

/** Snapshot of the document pushed from host to the interlinear webview. */
export interface InterlinearDocPayload {
  uri: string;
  version: number;
  text: string;
  spans: readonly InterlinearSpan[];
  mode: InterlinearMode;
  project?: string;
  hasProject: boolean;
}

/** Incremental batch of gloss states for a document version and cache generation. */
export interface InterlinearGlossesPayload {
  /** Monotonic cache generation; increments on project reload, switch, remove, or close. */
  generation: number;
  version: number;
  entries: Readonly<Record<string, InterlinearWordState>>;
  /** When true, prior gloss entries must be discarded before applying `entries`. */
  reset?: boolean;
}

/** Live analysis progress/counts for the interlinear top bar. */
export interface InterlinearStatusPayload {
  busy: boolean;
  glossed: number;
  total: number;
  message?: string;
}

/** Parameters for `search.morphemes` (`MorphemePicker` -> `engine.lexiconSearch`). */
export interface MorphemeSearchParams {
  query: string;
  kind?: LexiconMorphemeKind;
  category?: string;
  slot?: string;
  matchCase?: boolean;
  wholeWord?: boolean;
  limit?: number;
}

/** Reply from `search.morphemes`, keeping errors and no-project explicit. */
export type MorphemeSearchReply =
  | {
      kind: "ok";
      outcome: LexiconSearchOutcome;
      featureAbbreviations?: FeatureAbbreviations;
    }
  | { kind: "no-project" }
  | { kind: "error"; message: string };

/** How many entries the picker lists at most. */
export const ENTRY_CHOICE_LIMIT = 12;

/** One lexicon entry as the picker shows it: `ga · v · 'go'`. The id is the host's to put in the query; the view never shows it. */
export interface EntryChoice {
  id: string;
  /** The headword in the project's vernacular writing system, markers included (`-ga`). */
  form: string;
  /** The first sense's category abbreviation; empty when it has none. */
  category: string;
  /** The first sense's gloss; empty when it has none. */
  gloss: string;
}

/** The search view's whole state as plain JSON; `outcome` is the last finished search's. */
/** What the extension host pushes to a webview besides rpc replies. */
export type HostPush =
  /** The state moved: ask for it again. */
  | { type: "vern.changed" }
  | { type: "interlinear.doc"; payload: InterlinearDocPayload }
  | { type: "interlinear.glosses"; payload: InterlinearGlossesPayload }
  | { type: "interlinear.status"; payload: InterlinearStatusPayload };

export interface SearchState {
  /** The query text as typed. */
  query: string;
  status: "idle" | "running" | "done" | "cancelled" | "error";
  /** Why the last search failed: the engine's stable code and message. */
  error?: { code: string; message: string };
  /** A finished search's outcome, or while running the hits found so far (`partial`). */
  outcome?: WorkspaceOutcome;
  /** Set while running: `outcome` holds what the screened batches found so far, not the answer. */
  partial?: true;
  /** While running: files read, words found and screened. */
  progress?: SearchProgress;
  /** The folder the search reads, relative to its workspace folder; absent: the whole workspace. */
  scope?: string;
  project?: string;
  /** Which project `project` names (its own file): the name changes when another of it is added, this does not. */
  projectId?: string;
  /** What to call each hit's project (`WorkspaceHit.project`), when more than one is searched. */
  hitProjects?: Record<string, string>;
  /** Projects added since the shown search started: its results do not include them (#650). */
  notSearched?: string[];
  /** Projects removed that were open for the last search: its results were cleared, and this says why (#650). */
  removed?: string[];
  /** Writing systems for EntryCard previews in the morpheme picker. */
  ws?: WsInfo[];
  /** Cached PanGloss `inventory.featureAbbreviations` for feature formatting and tooltips. */
  featureAbbreviations?: FeatureAbbreviations;
  /** Mirrors `vern.morphemes.showFullFeatureNames` (default false). */
  showFullFeatureNames?: boolean;
  /** Monotonic counter incremented when the project switches or reloads, to invalidate webview caches. */
  resetKey?: number;
  /** Counts the times another project was picked or the project closed: the view drops its chosen morphemes. */
  projectEpoch?: number;
  /** Counts the queries the host started: the view takes a new one as its draft. */
  draft?: number;
  /** Test-only seed to open the morpheme picker in integration screenshots. */
  picker?: MorphemeSearchParams;
}

/** How far a running search has got. */
export interface SearchProgress {
  files: number;
  wordforms: number;
  screened: number;
  confirmed: number;
  maybe: number;
  /** Once every file is read and screened: survivors parsed so far of all of them. */
  confirming?: { done: number; total: number };
}

/** One row to accept: its key, and what the person changed in the Edit form (absent fields keep the proposal's). */
export interface RootAcceptItem {
  key: string;
  stem?: string;
  gloss?: string;
  classId?: string;
}

/** One word a root candidate explains, with its parse as text (affixes stripped). */
export interface RootWordState {
  word: string;
  count: number;
  parse: string;
  /** The parse by morpheme, in word order, so the view can set the stem apart (`stem` at PanGloss's `rootIndex`, else `affix`). */
  morphs?: { form: string; gloss?: string; kind?: string }[];
}

/** A root the last accept could not take, and why. */
export interface RootAcceptFailure {
  key: string;
  stem: string;
  reason: string;
}

/** One root candidate: a stem, the classes PanGloss ranked for it, and the unknown words it explains. */
export interface RootRowState {
  /** The NFC stem: what accept, reject and ignore name. */
  key: string;
  stem: string;
  /** The best class, which a plain accept writes (the first of `classes`). */
  classId: string;
  classLabel: string;
  /** Every class that fits the stem, best first. */
  classes: { id: string; label: string; sampleRoots: string[] }[];
  /** Distinct words explained, and their tokens. */
  wordCount: number;
  tokens: number;
  words: RootWordState[];
}

/** The Root finder's whole state as plain JSON. */
export interface RootFinderState {
  /** `no-stems`: the loaded PanGloss does not offer root proposals yet (quiet: the filter and count still work). */
  availability: "ready" | "no-project" | "no-stems";
  message?: string;
  project?: string;
  projects: { project: string; label: string }[];
  filter: { pattern: string; caseInsensitive: boolean };
  /** Unknown words, not another language, matching the filter; undefined until counted. */
  matching?: number;
  /** Their tokens. */
  tokens?: number;
  status: "idle" | "scanning" | "running" | "done" | "cancelled" | "error";
  /** Words asked about, of the matching ones. */
  progress: { done: number; total: number };
  /** Ranked by words explained, then tokens. */
  rows: RootRowState[];
  /** Classes seen in the proposals, for the Edit form. */
  classes: { id: string; label: string; sampleRoots: string[] }[];
  /** Quiet lines: words PanGloss could not decide, what an accept did. */
  notes: string[];
  /** PanGloss refused the roots file it was handed at start (a grammar-fingerprint mismatch): the added stems are not in use. */
  lexiconRefused?: string;
  /** Where "Learn more" goes when PanGloss lacks root proposals; the host decides, the view only links it. */
  docsUrl?: string;
  /** Roots the last accept did not take (the rest were taken); absent when it took all. */
  failures?: RootAcceptFailure[];
  error?: string;
}

/** One selected morpheme chip in Build a Word (`#292`). */
export interface BuildWordMorpheme {
  /** Unique chip key for React rendering and drag/keyboard reordering. */
  key: string;
  entryGuid: string;
  msaGuid: string;
  msaClass?: GenerateMsaClass;
  form: string;
  gloss?: string;
  category?: string;
  slot?: string;
  kind?: LexiconMorphemeKind;
  features?: string[];
}

/** Build a Word state pushed from host to webview (`#292`). */
export interface BuildWordState {
  availability: "ready" | "no-project" | "no-generate";
  project?: string;
  ws?: WsInfo[];
  root?: BuildWordMorpheme;
  affixes: BuildWordMorpheme[];
  templates?: TemplatesOutcome;
  templatesError?: string;
  outcome?: GenerateOutcome;
  /**
   * Maps `GenerateMorphemeSpan.item` (`0` = root, `1..N` = `generate` request morphemes)
   * to chip position (`-1` = root chip, `0..affixes.length-1` = affix chip index).
   */
  itemToChip?: number[];
  generating?: boolean;
  error?: string;
  featureAbbreviations?: FeatureAbbreviations;
  showFullFeatureNames?: boolean;
  resetKey?: number;
}

export type Method = keyof Api;

export type RpcRequest<K extends Method = Method> = {
  id: number;
  method: K;
  params: Api[K]["params"];
};

export type RpcResponse =
  | { id: number; result: unknown; error?: undefined }
  | { id: number; error: string; result?: undefined };
