import { isAbsolute, relative, sep } from "node:path";
import {
  buildWordReport,
  type EngineError,
  type MorphemeWord,
  type ReportInput,
  type ReportLanguage,
  type Result,
} from "@vern/engine";
import type { WordsController, WordsView } from "./words-controller.ts";

/** What a word report covers (#25). Paths are file-system paths. */
export type ReportScope =
  | { kind: "workspace" }
  | { kind: "folder"; fsPath: string }
  | { kind: "file"; fsPath: string };

/** True when the file is the scope's file or lies under its folder (never a sibling that shares a prefix). */
export function inScope(scope: ReportScope, fsPath: string): boolean {
  if (scope.kind === "workspace") return true;
  if (scope.kind === "file") return fsPath === scope.fsPath;
  const rel = relative(scope.fsPath, fsPath);
  return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}

/** The scope as the report title names it; `nameOf` shortens a path (workspace-relative in the host). */
export function scopeLabel(scope: ReportScope, nameOf: (p: string) => string = (p) => p): string {
  if (scope.kind === "workspace") return "workspace";
  return `${scope.kind} ${nameOf(scope.fsPath)}`;
}

/** The morpheme section's source: one morpheme query over the same scope, run after the words. */
export interface MorphemeSection {
  query: string;
  run(signal: AbortSignal): Promise<Result<{ confirmed: MorphemeWord[]; maybe: number }>>;
}

export interface WordReportOptions {
  scope: string;
  /** Builds the controller for the scope; `changed` fires as words are classified (progress). */
  controllerFor(changed: () => void): WordsController;
  signal: AbortSignal;
  generated?: string;
  morpheme?: MorphemeSection;
  /** Called as the scan and the checks advance. */
  onProgress?(view: WordsView): void;
}

/** The pure builder's input from a controller's classified words: classes from the view, places from the scan. */
export function reportInputOf(controller: WordsController, scope: string): ReportInput {
  const view = controller.view();
  const languages: ReportLanguage[] = view.languages.map((l) => ({
    project: l.project,
    label: l.label,
    words: l.groups.flatMap((g) =>
      g.words.map((w) => ({
        word: w.word,
        cls: g.key,
        count: w.count,
        occurrences: (controller.wordform(l.project, w.word)?.occurrences ?? []).map((o) => ({
          path: o.path,
          line: o.line,
        })),
      })),
    ),
  }));
  const scanned = controller.scanned;
  return {
    scope,
    languages,
    truncated: view.truncated,
    skippedFiles: scanned?.skipped ?? [],
    readErrors: scanned?.readErrors ?? [],
  };
}

const fail = (error: EngineError): Result<string> => ({ ok: false, error });

/**
 * Runs the Words pipeline over a scope and formats the Markdown. A cancel during the checks gives a report of
 * the words checked so far, marked incomplete; a cancel while still reading files gives `cancelled`. A
 * morpheme search that cannot run (no `screen`, a refused query) becomes a skipped section, not a failure.
 */
export async function generateWordReport(opts: WordReportOptions): Promise<Result<string>> {
  const controller = opts.controllerFor(() => opts.onProgress?.(controller.view()));
  const stop = () => controller.dispose();
  opts.signal.addEventListener("abort", stop, { once: true });
  try {
    await controller.refresh();
  } finally {
    opts.signal.removeEventListener("abort", stop);
  }
  const view = controller.view();
  if (view.status === "error")
    return fail({ code: "words_failed", message: view.error ?? "the word scan failed" });
  const scanned = controller.scanned !== undefined;
  if (opts.signal.aborted && !scanned)
    return fail({ code: "cancelled", message: "word report cancelled" });
  const input: ReportInput = {
    ...reportInputOf(controller, opts.scope),
    ...(opts.generated ? { generated: opts.generated } : {}),
    ...(opts.signal.aborted
      ? { incomplete: `cancelled after ${view.checked} of ${view.toCheck} words were checked` }
      : {}),
  };
  if (opts.morpheme && !opts.signal.aborted) {
    const r = await opts.morpheme.run(opts.signal);
    if (!r.ok && r.error.code === "cancelled")
      return fail({ code: "cancelled", message: "word report cancelled" });
    input.morpheme = r.ok
      ? { query: opts.morpheme.query, confirmed: r.value.confirmed, maybe: r.value.maybe }
      : { query: opts.morpheme.query, skipped: r.error.message };
  }
  return { ok: true, value: buildWordReport(input) };
}
