// Maps extractor diagnostics (xml.*, json.*, usfm.*, code.*) to editor problems. Pure, so it is
// unit-tested; features/search.ts turns the result into `vscode.Diagnostic`s.
import type { Diagnostic } from "@vern/extract";

export const EXTRACT_SOURCE = "vern extract";

export interface ExtractProblem {
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  message: string;
  code: string;
  source: typeof EXTRACT_SOURCE;
  /** Information or warning only: a file that does not parse is not an error in vern. */
  severity: "warning" | "information";
}

/** A draft Vern refuses (#231, #406): one warning on the file, with the reason and the limit, at its first line. */
export function refusedProblem(name: string, reason: string): ExtractProblem {
  return {
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    message: `${name} is not read: ${reason}.`,
    code: "office.refused",
    source: EXTRACT_SOURCE,
    severity: "warning",
  };
}

export function extractProblems(
  text: string,
  diagnostics: readonly Diagnostic[],
): ExtractProblem[] {
  const starts = [0];
  for (const m of text.matchAll(/\r\n|\r|\n/g)) starts.push(m.index + m[0].length);
  const at = (offset: number) => {
    const o = Math.max(0, Math.min(offset, text.length));
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] as number) <= o) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, character: o - (starts[lo] as number) };
  };
  return diagnostics.map((d) => ({
    range: { start: at(d.raw[0]), end: at(d.raw[1]) },
    message: d.message,
    code: d.code,
    source: EXTRACT_SOURCE,
    severity: d.severity === "info" ? "information" : "warning",
  }));
}
