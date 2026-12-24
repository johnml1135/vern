import { ADDED_STEMS_NOTE } from "../added-stems-note.ts";
import { formulaSafe } from "../internal/util.ts";
import type { Analysis } from "../types.ts";
import { coverageText } from "./coverage.ts";
import { needsTrace } from "./trace.ts";
import type { WorkspaceHit, WorkspaceOutcome } from "./workspace.ts";

export type ExportFormat = "tsv" | "csv";

/** The columns of an export, in order. */
export const EXPORT_COLUMNS = [
  "form",
  "answer",
  "tokens",
  "files",
  "analysis",
  "file counts",
  "reason",
] as const;

/** One analysis as the results show it: `headword (gloss) + headword (gloss)`. */
export function morphLine(a: Analysis): string {
  return a.morphs.map((m) => (m.gloss ? `${m.headword} (${m.gloss})` : m.headword)).join(" + ");
}

/** A hit as a row: its form, answer, tokens in all, files it is in, its analyses and tokens per file. */
export function exportRow(hit: WorkspaceHit): string[] {
  const perFile = Object.entries(hit.perFile).sort(
    (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
  );
  return [
    hit.wordform,
    hit.answer,
    String(hit.occurrenceCount),
    String(perFile.length),
    hit.analyses.map(morphLine).join(" | "),
    perFile.map(([path, n]) => `${path}: ${n}`).join("; "),
    hit.reason ?? "",
  ];
}

const tsvCell = (s: string) => formulaSafe(s).replace(/[\t\r\n]+/g, " ");
const csvCell = (s: string) => {
  const t = formulaSafe(s);
  return /[",\r\n]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t;
};

/**
 * What the export covers, as one comment line above the header: the coverage ("Partial: searched ... of ..."), how far the parsing got when it was stopped, and
 * how many hits have no morph line (an export after Cancel), so a saved file of a cut or stopped search never reads as complete.
 */
export function exportNote(
  outcome: Pick<WorkspaceOutcome, "coverage" | "confirm"> &
    Partial<Pick<WorkspaceOutcome, "hits" | "addedStemsUnsearched">>,
): string {
  const stopped = outcome.confirm.stopped
    ? `; stopped after parsing ${outcome.confirm.parsed} of ${outcome.confirm.survivors} words, the rest are maybe`
    : "";
  const listed = (outcome.hits ?? []).filter((h) => h.answer !== "no");
  const missing = listed.filter(needsTrace).length;
  const lines =
    missing > 0
      ? `; morph lines missing for ${missing} of ${listed.length} hits (export cancelled)`
      : "";
  const added = outcome.addedStemsUnsearched ? ` ${ADDED_STEMS_NOTE}` : "";
  return `# ${coverageText(outcome.coverage)}${stopped}${lines}.${added}`;
}

/**
 * Every listed hit of a search (confirmed, then maybe, then undecided; a `no` is not listed) as TSV or CSV: one
 * comment line (`exportNote`, starting `# `), a header row, then a row per hit. Tokens and files are exact
 * (`perFile`), not the places the results list; `reason` is the engine's code for a maybe or undecided word. The
 * CSV starts with a byte-order mark so a spreadsheet reads the vernacular text as UTF-8.
 */
export function exportSearch(
  outcome: Pick<WorkspaceOutcome, "hits" | "coverage" | "confirm" | "addedStemsUnsearched">,
  format: ExportFormat,
): string {
  const rows = [
    [...EXPORT_COLUMNS],
    ...outcome.hits.filter((h) => h.answer !== "no").map(exportRow),
  ];
  const note = exportNote(outcome);
  if (format === "tsv")
    return `${note}\n${rows.map((r) => r.map(tsvCell).join("\t")).join("\n")}\n`;
  return `\uFEFF${note}\r\n${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
}
