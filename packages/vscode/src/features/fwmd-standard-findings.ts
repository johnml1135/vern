// What the standard's own checker (markdown-it-fwmd `check()`, #319) adds to the Guide's checks: pure, vscode-free,
// and shared by the worker that runs `check()` and the tests.
import type { Diagnostic } from "markdown-it-fwmd/check";

export type StandardFinding = Diagnostic;

/**
 * The codes vern's own Guide checks already report (`parse().findings`, shown in Problems and in the live page).
 * `check()` finds the same problems under the same ids, so they are left out: a Problems list that said each one twice
 * would be noise. What is left is the standard's `fwmd.ws.bad-keyboard` and `fwmd.link.bad-guid`, which vern has no
 * check for. `fwmd-standard-findings.test.ts` pins both halves of this list against the standard's fixtures: a code
 * listed here must be reported by vern, a code left out must not be.
 */
export const REPORTED_BY_VERN: ReadonlySet<string> = new Set([
  "fwmd.example.empty",
  "fwmd.gloss.bad-line",
  "fwmd.gloss.duplicate-id",
  "fwmd.gloss.duplicate-tier",
  "fwmd.gloss.misaligned",
  "fwmd.gloss.missing-lang",
  "fwmd.gloss.missing-tier",
  "fwmd.gloss.missing-tx",
  "fwmd.gloss.unknown-tier",
  "fwmd.lang.duplicate",
  "fwmd.lang.invalid-tag",
  "fwmd.lang.no-analysis",
  "fwmd.lang.no-vernacular",
  "fwmd.ref.unknown",
  "fwmd.version.unsupported",
  "fwmd.ws.undeclared",
]);

/** A large Guide shows its most serious findings: hundreds of squiggles cost more than they tell. */
export const MAX_STANDARD_FINDINGS = 500;

const RANK = { error: 0, warning: 1, info: 2 } as const;

/** The standard's findings vern does not already report, the most serious first, at most `MAX_STANDARD_FINDINGS`. */
export function newFindings(all: readonly StandardFinding[]): StandardFinding[] {
  return all
    .filter((d) => !REPORTED_BY_VERN.has(d.code))
    .sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.line - b.line)
    .slice(0, MAX_STANDARD_FINDINGS);
}

/** What the worker answers to one request. */
export type CheckReply =
  | { id: number; ok: true; findings: StandardFinding[]; total: number }
  | { id: number; ok: false; error: string };
export interface CheckRequest {
  id: number;
  text: string;
}
