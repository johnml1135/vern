import type {
  Occurrence,
  SearchAnswer,
  SearchCounts,
  WordAnalysis,
  WorkspaceOutcome,
} from "@vern/engine";
import type { Entry, WsInfo } from "@vern/fieldworks/types";
import type { FwmdDocument, GuideChecks } from "@vern/fwmd";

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
}

/** Everything the analysis panel draws, as plain JSON. */
export interface PanelState {
  /** Project name, for `silfw:` links. */
  project?: string;
  ws: WsInfo[];
  /** The shown word's entries' FLEx headwords by entry guid (markers, homograph number), from the project index. */
  headwords?: Record<string, string>;
  /** The word being shown, in full detail. */
  analysis?: WordAnalysis;
  selection?: SelectionState;
  busy?: boolean;
  /** An engine or project problem, shown instead of an analysis. */
  message?: string;
}

/** Typed RPC between a webview and its host. Types only: every host reuses them. */
/** What `guide.run` did: it ran, or why it could not (nothing to run, no open project, no project with the Guide's language). */
export interface GuideRunResult {
  state: "ran" | "nothing" | "no-project" | "no-grammar";
}

export interface Api {
  /** The state the host last computed for this panel. */
  "analysis.current": { params: undefined; result: PanelState };
  /** Entry for a morph click; the host reads it from the project index. */
  "entry.get": { params: { id: string }; result: Entry | undefined };
  /** Copy a `silfw:` link to the clipboard; the host owns the clipboard. */
  "link.copy": { params: { link: string }; result: null };
  /** Show one word of a selection in full. */
  "analysis.show": { params: { word: string; project?: string }; result: null };
  /** The Guide working copy the preview shows, parsed by the host from the editor buffer. */
  "guide.current": { params: undefined; result: GuidePreview | undefined };
  /** Read-only checks of the previewed working copy's ```{.gloss}` examples (vern #14); slower than `guide.current`, so asked separately. `undefined` when `revision` is no longer the working copy's. */
  "guide.checks": {
    params: { revision: number; uri: string };
    result: GuideChecksReply | undefined;
  };
  /** Read-only results of the previewed working copy's `motif-query` blocks, run through morpheme search over the workspace files (vern #14). Slower than `guide.checks`, so asked separately; never starts an engine. `undefined` when `revision` is no longer the working copy's. */
  "guide.queries": {
    params: { revision: number; uri: string };
    result: GuideQueriesReply | undefined;
  };
  /** The "Run checks" button of the preview: the same action as `vern.guide.run` (starts the engines the Guide needs, then checks and queries again; the person was told in the editor when there is nothing to run). The host posts `guide.changed` when the results are in. */
  "guide.run": { params: undefined; result: GuideRunResult };
  /** The preview was scrolled: reveal the source of this top-level block in the editor. Does nothing when the working copy is not visible in an editor. */
  "guide.reveal": { params: { block: number }; result: null };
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
  /** The morpheme picker: lexicon entries of the open project whose form or gloss starts with `text` (best first, at most `ENTRY_CHOICE_LIMIT`), or the one entry with this `id` (for a query that names it), or `sample`: at most `ENTRY_CHOICE_LIMIT` entries that have a category and a meaning, to show what can be typed when a search finds nothing (#297). `null` when no project lexicon is loaded (the view says so); `[]` when nothing matches. */
  "search.entries": {
    params: { text: string } | { id: string } | { sample: true };
    result: EntryChoice[] | null;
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
  "roots.accept": { params: { items: RootAcceptItem[] }; result: null };
  /** Hide rows for this session. */
  "roots.reject": { params: { keys: string[] }; result: null };
  /** Put every word of these rows on the ignore list. */
  "roots.ignore": { params: { keys: string[] }; result: null };
  /** Reveal an occurrence in an editor. */
  "occurrence.open": { params: { occurrence: Occurrence }; result: null };
}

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
  { type: "vern.changed" };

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

/** The checks of one working copy revision; the view shows them only against that revision. */
export interface GuideChecksReply {
  revision: number;
  uri: string;
  checks: GuideChecks;
}

/** One word a Guide query matched, as far as the screen and the confirming parse could say. */
export interface GuideQueryHit {
  wordform: string;
  answer: SearchAnswer;
  /** Why `maybe` or `undecided` stayed so (the engine's stable code). */
  reason?: string;
  occurrences: number;
  /** The first place it was found; the view shows it, it is not clickable from the Guide. */
  first?: Occurrence;
}

/** How a `motif-query` block fared. Never silent: a query vern cannot run says why. */
export type GuideQueryOutcome =
  | {
      state: "done";
      counts: SearchCounts;
      /** Confirmed, then maybe, then undecided, at most `MAX_QUERY_HITS`; `hitsOmitted` more were found. */
      hits: GuideQueryHit[];
      hitsOmitted: number;
      /** The project whose grammar answered. */
      project: string;
      files: number;
      wordforms: number;
      /** Distinct wordforms the cap left unsearched. */
      truncated: number;
      /** Files that could not be read or extracted. */
      readErrors: number;
    }
  /** The grammar's screen turned the query down (a stale id, or a construct it cannot model). */
  | { state: "refused"; code: string; message: string }
  /** The run line or query is not one vern can run, or the search failed. */
  | { state: "error"; code: string; message: string }
  /** Nothing was run: no project, no project for the Guide's language, or its engine is not loaded (never started for a Guide). */
  | {
      state: "not-loaded";
      reason: "no-project" | "no-grammar" | "engine-not-loaded";
      project?: string;
    }
  /** Over the per-Guide limit of runs. */
  | { state: "skipped"; message: string };

export type GuideQueryResult = {
  block: number;
  query?: string;
  /** Keys of the block that Motif reads and vern does not (`expect`, `columns`, `sort`); shown, never silently dropped. */
  ignored?: string[];
} & GuideQueryOutcome;

/** The query results of one working copy revision; the view shows them only against that revision. */
export interface GuideQueriesReply {
  revision: number;
  uri: string;
  queries: GuideQueryResult[];
}

/** A paragraph of a FieldWorks text, shown read-only: FieldWorks owns it, a change goes through Motif Draft and a person's Apply. */
export interface GuideReference {
  guid: string;
  kind: "text" | "paragraph" | "segment";
  /** Where it comes from, e.g. `Kuwento, paragraph 3, segment 2`. */
  source: string;
  paragraphs: { runs: { ws: string; text: string }[] }[];
  /** Paragraphs of a text left out to keep the preview short. */
  omitted: number;
}

export interface GuidePreview {
  document: FwmdDocument;
  /** The editor document's version; it grows with every edit. */
  revision: number;
  /** The file name, for the preview's title. */
  name: string;
  /** The working copy's document uri; checks are shown only for the working copy they were made for. */
  uri: string;
  /** The texts, paragraphs and segments the working copy's links name, by lower-case guid. Absent without an open project. */
  references?: Record<string, GuideReference>;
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
