// Messages between the extension host and the live-editor webview. Plain JSON, no vscode types.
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
  | { method: "runAction"; index: number };

export type Response =
  | { method: "hover"; html: string[] }
  | { method: "codeActions"; actions: WireAction[] }
  | { method: "runAction"; done: boolean };

export type HostToWeb =
  /** A fresh session: replace the document. Sent on open, and again whenever the two sides could not be reconciled. */
  | { type: "init"; session: number; text: string; config: LiveConfig }
  /** Updates `from` .. `from + updates.length` of the session's log; the client's own are its confirmations. */
  | { type: "updates"; session: number; from: number; updates: WireUpdate[] }
  | { type: "config"; config: LiveConfig }
  | { type: "diagnostics"; items: WireDiagnostic[] }
  | { type: "response"; id: number; ok: boolean; result?: Response; error?: string };

export type WebToHost =
  | { type: "ready" }
  | { type: "push"; session: number; version: number; updates: WireUpdate[] }
  | { type: "request"; id: number; request: Request };
