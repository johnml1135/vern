import type { Diagnostic } from "markdown-it-fwmd/check";

export interface DiagnosticRange {
  startLine: number;
  startChar: number;
  endLine: number;
  endChar: number;
}

/**
 * Maps 1-based `markdown-it-fwmd` diagnostic positions to 0-based UTF-16 ranges.
 * Token-level diagnostics map to their exact column span; line/block diagnostics map to the full line(s).
 */
export function toDiagnosticRange(
  d: Diagnostic,
  getLineLength: (lineZeroBased: number) => number,
  lineCount?: number,
): DiagnosticRange {
  const maxLine = lineCount !== undefined ? Math.max(0, lineCount - 1) : undefined;
  const clampLine = (zeroBased: number) => {
    const nonNeg = Math.max(0, zeroBased);
    return maxLine !== undefined ? Math.min(nonNeg, maxLine) : nonNeg;
  };

  const startLine = clampLine(d.line - 1);
  if (d.column !== undefined && d.endColumn !== undefined && d.endLine === undefined) {
    const lineLen = Math.max(0, getLineLength(startLine));
    const startChar = Math.min(Math.max(d.column - 1, 0), lineLen);
    const endChar = Math.min(Math.max(d.endColumn - 1, startChar), lineLen);
    return { startLine, startChar, endLine: startLine, endChar };
  }

  const endLine = Math.max(startLine, clampLine((d.endLine ?? d.line) - 1));
  const endChar = Math.max(0, getLineLength(endLine));
  return { startLine, startChar: 0, endLine, endChar };
}

/** Maps `markdown-it-fwmd` severity strings to `vscode.DiagnosticSeverity` numeric codes. */
export function toSeverityCode(severity: Diagnostic["severity"]): 0 | 1 | 2 {
  switch (severity) {
    case "error":
      return 0;
    case "warning":
      return 1;
    case "info":
      return 2;
  }
}
