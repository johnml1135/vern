// Maps the Guide checks' findings to editor diagnostics (#14): which source line and word each one is about.
// Pure (no `vscode` import) so it is unit-tested; guide.ts turns the result into `vscode.Diagnostic`s.
import type { CheckFinding, FwmdDocument, GuideChecks } from "@vern/fwmd";
import type { GuideQueryResult } from "@vern/ui/host";

export interface ProblemRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

export interface Problem {
  range: ProblemRange;
  message: string;
  /** The finding's code (a Motif `guide.*` code or a `vern.*` one). */
  code: string;
  /** `vern` for vern's own checks, `vern (Motif rule)` for the codes whose triggers are Motif's. */
  source: "vern" | "vern (Motif rule)";
  severity: "warning" | "information";
}

export const sourceOf = (f: CheckFinding): Problem["source"] =>
  f.source === "vern" ? "vern" : "vern (Motif rule)";

// Findings about morpheme and gloss counts or unknown morphemes read the morphemes line; the others the word line.
const MORPH_LINE_CODES = new Set([
  "guide.interlinear-misaligned",
  "guide.interlinear-unknown-morpheme",
]);

interface SourceLine {
  line: number;
  /** Offset of the line's first character in the document. */
  start: number;
  text: string;
}

function linesOf(text: string, from: number, to: number): SourceLine[] {
  const out: SourceLine[] = [];
  let line = 0;
  for (let i = text.indexOf("\n"); i >= 0 && i < from; i = text.indexOf("\n", i + 1)) line++;
  // A block starts at its first character, which is the start of its line.
  let start = text.lastIndexOf("\n", from - 1) + 1;
  while (start <= to && start < text.length) {
    const nl = text.indexOf("\n", start);
    const end = nl < 0 ? text.length : nl;
    out.push({ line, start, text: text.slice(start, end) });
    if (nl < 0) break;
    start = nl + 1;
    line++;
  }
  return out;
}

/**
 * The words of a labelled line as the check reads them (cut at white space and U+200B), with their source columns.
 * The `[...]{.v}` markup is not part of a word: brackets, a `{...}` group after `]`, and escaping backslashes are
 * skipped while the columns still refer to the source line.
 */
export function wordColumns(sourceLine: string, label: string): { start: number; end: number }[] {
  const m = new RegExp(`^${label}:[ \\t]?`, "i").exec(sourceLine);
  if (!m) return [];
  const out: { start: number; end: number }[] = [];
  let cur: { start: number; end: number } | undefined;
  const flush = () => {
    if (cur) out.push(cur);
    cur = undefined;
  };
  let afterClose = false;
  for (let i = m[0].length; i < sourceLine.length; i++) {
    const c = sourceLine[i] as string;
    if (afterClose && c === "{") {
      const close = sourceLine.indexOf("}", i);
      if (close >= 0) {
        i = close;
        afterClose = false;
        continue;
      }
    }
    afterClose = false;
    if (c === "[") continue;
    if (c === "]") {
      afterClose = true;
      continue;
    }
    if (c === "\\" && i + 1 < sourceLine.length) {
      // The escaped character is text, whatever it is (`\[` is a bracket, not markup).
      i++;
      const e = sourceLine[i] as string;
      if (/[\s\u200b]/u.test(e)) flush();
      else cur = cur ? { start: cur.start, end: i + 1 } : { start: i - 1, end: i + 1 };
      continue;
    }
    if (/[\s​]/u.test(c)) {
      flush();
      continue;
    }
    cur = cur ? { start: cur.start, end: i + 1 } : { start: i, end: i + 1 };
  }
  flush();
  return out;
}

/**
 * One problem per finding. A finding about a column points at that word of the morphemes line (counts, unknown
 * morphemes) or of the word line (the live-parse checks); one about the whole example points at its word line, or at
 * the opening line when the example has none.
 */
export function guideProblems(text: string, doc: FwmdDocument, checks: GuideChecks): Problem[] {
  const out: Problem[] = [];
  for (const il of checks.interlinears) {
    const block = doc.blocks[il.block];
    if (block?.kind !== "interlinear" || !block.range) continue;
    const lines = linesOf(text, block.range.start, block.range.end - 1);
    const open = lines[0];
    if (!open) continue;
    const byLabel = (label: string) =>
      lines.find((l) => l.text.toLowerCase().startsWith(`${label}:`));
    for (const f of il.findings) {
      const label = MORPH_LINE_CODES.has(f.code) && f.column !== undefined ? "morphemes" : "word";
      const target: SourceLine = byLabel(label) ?? byLabel("word") ?? open;
      let from = 0;
      let to = target.text.length;
      if (f.column !== undefined && target !== open) {
        const w = wordColumns(target.text, label)[f.column];
        if (w) [from, to] = [w.start, w.end];
      }
      out.push({
        range: {
          start: { line: target.line, character: from },
          end: { line: target.line, character: to },
        },
        message: f.message,
        code: f.code,
        source: sourceOf(f),
        severity: f.severity === "advisory" ? "warning" : "information",
      });
    }
  }
  return out;
}

const WHY_NOT_RUN = {
  "no-project": "no FieldWorks project is open",
  "no-grammar": "no Vern project has the Guide's language",
  "engine-not-loaded": "the project's engine is not loaded (Vern never starts one for a Guide)",
} as const;

/** One line of what a query block's result is, for the editor; the viewer shows the table. */
export function queryLine(q: GuideQueryResult): string {
  switch (q.state) {
    case "done": {
      const c = q.counts;
      return `${c.confirmed} confirmed, ${c.maybe} maybe, ${c.undecided} undecided, ${c.no} no (live over the workspace files; read only, not part of the Guide)`;
    }
    case "refused":
      return `refused by the screen: ${q.message}`;
    case "error":
      return `cannot run: ${q.message}`;
    case "not-loaded":
      return `not run: ${WHY_NOT_RUN[q.reason]}`;
    case "skipped":
      return q.message;
  }
}

/** One problem per `motif-query` block, on the fence's opening line: its live result, or why it could not run. */
export function queryProblems(
  text: string,
  doc: FwmdDocument,
  queries: readonly GuideQueryResult[],
): Problem[] {
  const out: Problem[] = [];
  for (const q of queries) {
    const block = doc.blocks[q.block];
    if (block?.kind !== "fence" || !block.range) continue;
    const open = linesOf(text, block.range.start, block.range.start)[0];
    if (!open) continue;
    out.push({
      range: {
        start: { line: open.line, character: 0 },
        end: { line: open.line, character: open.text.length },
      },
      message: `Query: ${queryLine(q)}`,
      code: `vern.query-${q.state}`,
      source: "vern",
      severity: q.state === "refused" || q.state === "error" ? "warning" : "information",
    });
  }
  return out;
}
