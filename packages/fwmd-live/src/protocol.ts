// Messages between the extension host and the live-editor webview. Plain JSON, no vscode types.
import type { GuideQueryResult } from "@vern/ui/host";
import type { LiveConfig } from "./config.ts";

/** One CodeMirror transaction: its `ChangeSet` as JSON, and who made it. */
export interface WireUpdate {
  clientID: string;
  changes: unknown;
}

/** A zero-based line and UTF-16 character, as the host's TextDocument spells it. */
export interface WirePosition {
  line: number;
  character: number;
}

export interface WireDiagnostic {
  start: WirePosition;
  end: WirePosition;
  /** LSP severities: 1 error, 2 warning, 3 information, 4 hint. */
  severity: 1 | 2 | 3 | 4;
  message: string;
  source?: string;
  code?: string;
}

export interface WireAction {
  index: number;
  title: string;
}

/** One thing a link can point at, as the host's project index lists it (the host builds the markup). */
export interface WireLinkItem {
  guid: string;
  name: string;
  description: string;
  kind: "guide" | "lexicon" | "text";
}

/** One analysis of a word as the interlinear model lays it out, with the three tier words that write it into a gloss. */
export interface WireWordAnalysis {
  /** `A1`, `A2`, ... */
  tab: string;
  guessed: boolean;
  /** The model's rows without the Word row: a label and one cell per morpheme. */
  rows: { label: string; cells: string[] }[];
  tiers: { mb: string; ge: string; ps: string };
}

/**
 * One gloss of an entry that has the morpheme's form: the gloss it would write into `\ge` (already one morpheme).
 * Senses of the entry that write the same gloss are this one row (#384).
 */
export interface WireSense {
  /** The id of the first sense with this gloss, unique in the list. */
  key: string;
  gloss: string;
  /** The entry's headword, with its homograph number. */
  entry: string;
  /** The parts of speech (abbreviations) of the senses that write this gloss, each once. */
  pos?: string[];
  /** Their definitions, each once. */
  definitions?: string[];
}

export type Request =
  | { method: "hover"; position: WirePosition }
  | { method: "codeActions"; start: WirePosition; end: WirePosition }
  | { method: "runAction"; index: number }
  /** The live results of the document's `motif-query` blocks (the Guide's own runner). */
  | { method: "queries" }
  /** Link picker: what the project index lists that matches `query` (read only; never writes the project). */
  | { method: "linkCandidates"; query: string }
  /** The canonical fwmd link text for one picked item, from the writer, so the page never builds markup. */
  | {
      method: "linkMarkup";
      guid: string /** The selected words, to be the link's text (#373); else the entry's name. */;
      text?: string;
    }
  /** Gloss picker: the senses of the entries whose form is `form` (a `\mb` morpheme), from the project index (#372). */
  | { method: "morphemeSenses"; form: string }
  /** Morpheme and gloss picker: the analyses of one word, as interlinear models. */
  | { method: "wordAnalyses"; word: string }
  /** The number of each gloss fence, from the host's one read of the Guide: the page never parses the document itself. */
  | { method: "labels" }
  /** Where a picture's local file is, as the host will let the page read it (the host resolves the real path). */
  | { method: "picture"; path: string }
  /** Insert picture: the host opens its file picker (rooted at the Guide's folder) and asks the alt text; it answers with the markup. */
  | { method: "pictureMarkup" };

export type Response =
  | { method: "hover"; html: string[] }
  | { method: "codeActions"; actions: WireAction[] }
  | { method: "runAction"; done: boolean }
  /** `current: false` means the document changed during the run; ask again. `line` is the fence's zero-based line. */
  | { method: "queries"; current: boolean; results: { line: number; result: GuideQueryResult }[] }
  | { method: "linkCandidates"; items: WireLinkItem[] }
  /** `markup` is undefined when no project is open or the item is gone. */
  | { method: "linkMarkup"; markup?: string }
  /** `note` says why there is nothing to pick (no project, no entry with that form). */
  | { method: "morphemeSenses"; senses: WireSense[]; note?: string }
  /** `note` says why there is nothing to pick (no project, no engine, the word does not parse). */
  | { method: "wordAnalyses"; analyses: WireWordAnalysis[]; note?: string }
  /** `line` is the zero-based line the fence opens on; `label` is `1`, `2b`, ... without brackets. */
  | { method: "labels"; current: boolean; labels: { line: number; label: string }[] }
  /** `uri` is a webview address; else `note` says why the picture is not shown (missing, or outside the workspace). */
  | { method: "picture"; uri?: string; note?: string }
  /** `markup` is `![alt](path)`; neither field means the person cancelled; `note` says why a pick was refused (outside the workspace, not a picture). */
  | { method: "pictureMarkup"; markup?: string; note?: string };

export type HostToWeb =
  /** A fresh session: replace the document. Sent on open, and again whenever the two sides could not be reconciled. */
  | {
      type: "init";
      session: number;
      text: string;
      config: LiveConfig;
      /** The page's typing in flight is not to be merged over `text`: the host took it (it is in `text`) or refused it. */
      drop: boolean;
    }
  /** Updates `from` .. `from + updates.length` of the session's log; the client's own are its confirmations. */
  | { type: "updates"; session: number; from: number; updates: WireUpdate[] }
  | { type: "config"; config: LiveConfig }
  /** The query results may have changed under an unchanged document (the engine loaded, the searched files changed): ask again. */
  | { type: "queriesChanged" }
  /** Push what is typed now and say `flushed` once the document has it (the host is about to save). */
  | { type: "flush"; token: number }
  | {
      type: "diagnostics";
      items: WireDiagnostic[] /** All findings; `items` holds at most the first screenful of them. */;
      guideTotal?: number;
      otherTotal?: number;
      /** The first read of a large Guide is still running: the page says so instead of showing an empty list as "no findings" (#381). */
      checking?: boolean;
    }
  /** Put the caret here and scroll it into view: a Problems row or a Find-in-Files hit was clicked (#273). */
  | { type: "reveal"; position: { line: number; character: number } }
  /** Open one of the pickers as the toolbar button would (a command from the palette, #374). */
  | { type: "pick"; picker: "link" | "morphemes" | "gloss" | "picture" }
  /**
   * The answer to a request. `session` and `version` say which text the host's authority held when the request came
   * in: the page takes a `current` reply only when it has confirmed that version and has typed nothing since (#422).
   */
  | {
      type: "response";
      id: number;
      ok: boolean;
      result?: Response;
      error?: string;
      session?: number;
      version?: number;
    };

export type WebToHost =
  | { type: "ready" }
  | { type: "push"; session: number; version: number; updates: WireUpdate[] }
  | { type: "request"; id: number; request: Request }
  /** Every change typed before the `flush` with this token is in the document (or the page was reset). */
  | { type: "flushed"; token: number }
  /** An uncaught error, a rejected promise or a blocked resource (CSP) in the page: the host logs it and tests read it. */
  | { type: "error"; message: string };
