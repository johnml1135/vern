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

export type Request =
  | { method: "hover"; position: WirePosition }
  | { method: "codeActions"; start: WirePosition; end: WirePosition }
  | { method: "runAction"; index: number }
  /** The live results of the document's `motif-query` blocks (the Guide's own runner). */
  | { method: "queries" };

export type Response =
  | { method: "hover"; html: string[] }
  | { method: "codeActions"; actions: WireAction[] }
  | { method: "runAction"; done: boolean }
  /** `current: false` means the document changed during the run; ask again. `line` is the fence's zero-based line. */
  | { method: "queries"; current: boolean; results: { line: number; result: GuideQueryResult }[] };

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
  | { type: "diagnostics"; items: WireDiagnostic[] }
  /** Put the caret here and scroll it into view: a Problems row or a Find-in-Files hit was clicked (#273). */
  | { type: "reveal"; position: { line: number; character: number } }
  | { type: "response"; id: number; ok: boolean; result?: Response; error?: string };

export type WebToHost =
  | { type: "ready" }
  | { type: "push"; session: number; version: number; updates: WireUpdate[] }
  | { type: "request"; id: number; request: Request }
  /** Every change typed before the `flush` with this token is in the document (or the page was reset). */
  | { type: "flushed"; token: number }
  /** An uncaught error, a rejected promise or a blocked resource (CSP) in the page: the host logs it and tests read it. */
  | { type: "error"; message: string };
