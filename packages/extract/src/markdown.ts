/**
 * Markdown and fwmd text as spans, read by FieldWorks Markdown's own parser (`markdown-it-fwmd/runs`, vendored at the
 * commit in fwmd.pin.json). This file only turns its runs into vern's spans; what the text means is the parser's.
 */
import {
  type BlockAt,
  type DocContext,
  type Diagnostic as FwmdDiagnostic,
  type Run,
  readBlockSteps,
  readContext,
} from "../vendor/markdown-it-fwmd/runs.js";
import { bomLength, OffsetMapBuilder } from "./offset-map.ts";
import type { Diagnostic, Extraction, Span } from "./types.ts";

/**
 * The front matter of `head` as the parser reads it. vern gives `.v` and `.a` a language only in a file that says
 * `fwmd: 1`, also in a `.fw.md` file.
 */
export function documentContext(head: string, fwmd: boolean): DocContext {
  const context = readContext(head, { fwmd });
  if (context.version !== "1") {
    delete context.vernacular;
    delete context.analysis;
  }
  return context;
}

/** The kinds of run that are words to check: running text, and a gloss's `\tx` line. */
const CHECKED = new Set<Run["kind"]>(["prose", "tx"]);

/** The spans of the runs: one per stretch with a known position, ends trimmed, blank ones left out. */
function runsToSpans(runs: readonly Run[]): Span[] {
  const spans: Span[] = [];
  for (const run of runs) {
    if (!CHECKED.has(run.kind)) continue;
    let i = 0;
    while (i < run.map.length) {
      // A stretch with no known position (`sourceFrom` -1) can't be underlined, so it ends the span.
      let j = i;
      while (j < run.map.length && (run.map[j] as Run["map"][number])[1] >= 0) j++;
      if (j > i) addSpan(spans, run, i, j);
      i = j + 1;
    }
  }
  return spans;
}

/** The span of the map entries `[i, j)` of `run`. */
function addSpan(spans: Span[], run: Run, i: number, j: number): void {
  let a = (run.map[i] as Run["map"][number])[0];
  const last = run.map[j - 1] as Run["map"][number];
  let b = last[0] + last[2];
  while (a < b && /\s/.test(run.text[a] as string)) a++;
  while (b > a && /\s/.test(run.text[b - 1] as string)) b--;
  if (a >= b) return;
  const map = new OffsetMapBuilder();
  let from = -1;
  let to = -1;
  for (let k = i; k < j; k++) {
    const [at, source, length, sourceLength] = run.map[k] as Run["map"][number];
    const lo = Math.max(a, at);
    const hi = Math.min(b, at + length);
    if (lo >= hi) continue;
    // Equal lengths correspond one to one and can be cut; an entity or a CRLF stands whole for its source.
    const literal = length === sourceLength;
    const start = literal ? source + (lo - at) : source;
    const size = literal ? hi - lo : sourceLength;
    map.add(literal ? hi - lo : length, start, size);
    if (from < 0) from = start;
    to = start + size;
  }
  const span = { text: run.text.slice(a, b), raw: [from, to] as const, map: map.build() };
  spans.push(run.lang ? { ...span, languages: [run.lang] } : span);
}

/** The findings vern shows: a `.v` or `.a` that names no language. The rest are for FWMD's own checker. */
const SHOWN: Record<string, string> = {
  "fwmd.lang.no-vernacular":
    "This says .v, but the front matter has no `vernacular:` tag, so it has no language.",
  "fwmd.lang.no-analysis":
    "This says .a, but the front matter has no `analysis:` tag, so it has no language.",
};

function toDiagnostics(text: string, at: BlockAt, found: readonly FwmdDiagnostic[]): Diagnostic[] {
  const shown = found.filter((d) => SHOWN[d.code] !== undefined);
  if (shown.length === 0) return [];
  const starts = [at.offset === 0 ? bomLength(text) : 0];
  for (const m of text.matchAll(/\r\n?|\n/g)) starts.push(m.index + m[0].length);
  return shown.map((d) => {
    const line = starts[d.line - (at.line ?? 1)] ?? 0;
    const from = at.offset + line + (d.column ?? 1) - 1;
    const to = at.offset + line + (d.endColumn ?? d.column ?? 1) - 1;
    return {
      severity: d.severity,
      code: d.code,
      message: SHOWN[d.code] as string,
      raw: [from, to],
    };
  });
}

export type { BlockAt, DocContext, FwmdDiagnostic };

/** Raw diagnostics from FWMD's own checker (`markdown-it-fwmd/runs`) for a whole file or one block. */
export function* readFwmdDiagnosticsSteps(
  text: string,
  at: BlockAt,
): Generator<void, readonly FwmdDiagnostic[]> {
  const { diagnostics } = yield* readBlockSteps(text, at);
  return diagnostics;
}

/** Reads a whole file or one block of it, a step at a time. */
export function* readPieceSteps(text: string, at: BlockAt): Generator<void, Extraction> {
  const { runs, diagnostics } = yield* readBlockSteps(text, at);
  return { spans: runsToSpans(runs), diagnostics: toDiagnostics(text, at, diagnostics) };
}
