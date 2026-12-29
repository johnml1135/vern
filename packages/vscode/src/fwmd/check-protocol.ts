import type { Diagnostic } from "markdown-it-fwmd/check";

export type { Diagnostic };

export interface CheckRequest {
  id: number;
  text: string;
}

export type CheckReply =
  | { id: number; ok: true; diagnostics: Diagnostic[] }
  | { id: number; ok: false; error: string };
