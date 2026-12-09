import { isAbsolute, relative, sep } from "node:path";
import {
  buildWordReport,
  type EngineError,
  type MorphemeWord,
  type ReportInput,
  type ReportLanguage,
  type Result,
  type WorkspaceOutcome,
  type WorkspaceWords,
} from "@vern/engine";
import type { SharedScan, WordsController, WordsDeps, WordsView } from "./words-controller.ts";

/** The scan a report used: when its files were read, and the shared generation it belongs to. */
export interface ScanStamp {
  at?: Date;
  generation?: number;
}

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
  /** The scan the controller took (`scopedScan` fills it): its time is shown, even when the scan is the Words view's and older. */
  stamp?: ScanStamp;
  /** True when the shared scan changed since `stamp` (files were edited while the report ran). */
  stale?(stamp: ScanStamp): boolean;
  morpheme?: MorphemeSection;
  /** Called as the scan and the checks advance. */
  onProgress?(view: WordsView): void;
}

/** Places kept per word in the report; counts stay exact. */
export const REPORT_PLACES = 20;

/**
 * The words of a scan that lie in a scope. A word's count and per-file counts are those of the files in scope
 * (exact: the scan keeps tokens per file), its places are the kept ones in scope. Nothing is copied but what
 * changes: a word wholly in scope keeps its entry.
 */
export function scopeWords(scan: WorkspaceWords, keep: (path: string) => boolean): WorkspaceWords {
  return {
    ...scan,
    skipped: scan.skipped.filter(keep),
    readErrors: scan.readErrors.filter((e) => keep(e.path)),
    unrouted: new Map([...scan.unrouted].filter(([p]) => keep(p))),
    groups: scan.groups.map((g) => {
      const wordforms: WorkspaceWords["groups"][number]["wordforms"] = new Map();
      for (const [word, occ] of g.wordforms) {
        const perFile = new Map([...occ.perFile].filter(([p]) => keep(p)));
        if (perFile.size === 0) continue;
        if (perFile.size === occ.perFile.size) {
          wordforms.set(word, occ);
          continue;
        }
        wordforms.set(word, {
          occurrences: occ.occurrences.filter((o) => keep(o.path)),
          count: [...perFile.values()].reduce((a, b) => a + b, 0),
          perFile,
        });
      }
      return { ...g, wordforms };
    }),
  };
}

/**
 * The report controller's `scan`: the shared reading (the Words view's, read once for every view), narrowed to
 * the scope. It never asks for a fresh read, so a report after the Words view scanned reads no file.
 */
export function scopedScan(
  shared: SharedScan,
  read: (signal: AbortSignal) => Promise<Result<WorkspaceWords>>,
  keep: ((path: string) => boolean) | undefined,
  /** Filled with when the scan taken was read and its generation, so the report can say how old it is. */
  stamp?: ScanStamp,
): WordsDeps["scan"] {
  return async (signal) => {
    const r = await shared.get(read, signal, false);
    if (r.ok && stamp) {
      const at = shared.timeOf(r.value);
      if (at) stamp.at = at;
      stamp.generation = shared.generation;
    }
    return r.ok && keep ? { ok: true, value: scopeWords(r.value, keep) } : r;
  };
}

/** The morpheme section from a search outcome: confirmed words with tokens, and how many more may use it. */
export function morphemeSectionOf(outcome: WorkspaceOutcome): {
  confirmed: MorphemeWord[];
  maybe: number;
} {
  return {
    confirmed: outcome.hits
      .filter((h) => h.answer === "confirmed")
      .map((h) => ({ word: h.wordform, count: h.occurrenceCount })),
    maybe: outcome.hits.filter((h) => h.answer === "maybe").length,
  };
}

/** The pure builder's input from a controller's classified words: classes from the view, counts and places from the scan. */
export function reportInputOf(controller: WordsController, scope: string): ReportInput {
  const view = controller.view();
  const languages: ReportLanguage[] = view.languages.map((l) => ({
    project: l.project,
    label: l.label,
    words: l.groups.flatMap((g) =>
      g.words.map((w) => {
        const found = controller.wordform(l.project, w.word);
        return {
          word: w.word,
          cls: g.key,
          count: w.count,
          places: (found?.occurrences ?? []).slice(0, REPORT_PLACES),
          files: found?.perFile ?? new Map<string, number>(),
        };
      }),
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
 * the words checked so far, marked incomplete (so does a cancel during the morpheme search); a cancel while still
 * reading files gives `cancelled`. A
 * morpheme search that cannot run (no `screen`, a refused query) becomes a skipped section, not a failure.
 */
export async function generateWordReport(opts: WordReportOptions): Promise<Result<string>> {
  const controller = opts.controllerFor(() => opts.onProgress?.(controller.view()));
  const stop = () => controller.dispose();
  opts.signal.addEventListener("abort", stop, { once: true });
  try {
    await controller.load();
  } finally {
    opts.signal.removeEventListener("abort", stop);
  }
  const view = controller.view();
  // PanGloss's own code is kept (`unsupported_op` for a server without `check`).
  if (view.status === "error")
    return fail({
      code: view.errorCode ?? "words_failed",
      message: view.error ?? "the word scan failed",
    });
  const scanned = controller.scanned !== undefined;
  if (opts.signal.aborted && !scanned)
    return fail({ code: "cancelled", message: "word report cancelled" });
  const input: ReportInput = {
    ...reportInputOf(controller, opts.scope),
    ...(opts.generated ? { generated: opts.generated } : {}),
    ...(opts.stamp?.at ? { scanned: opts.stamp.at.toISOString() } : {}),
    ...(opts.stamp && opts.stale?.(opts.stamp) ? { filesChanged: true } : {}),
    ...(opts.signal.aborted
      ? {
          incomplete: `cancelled after ${view.checked} of ${view.toCheck} words were checked; the totals cover the checked words only`,
        }
      : {}),
  };
  if (opts.morpheme) {
    // Cancelled before or during the search: the finished word report stays, marked, with the section skipped.
    const r = opts.signal.aborted
      ? ({ ok: false, error: { code: "cancelled", message: "cancelled" } } as const)
      : await opts.morpheme.run(opts.signal);
    if (!r.ok && r.error.code === "cancelled" && !input.incomplete)
      input.incomplete = "cancelled during the morpheme search";
    input.morpheme = r.ok
      ? { query: opts.morpheme.query, confirmed: r.value.confirmed, maybe: r.value.maybe }
      : { query: opts.morpheme.query, skipped: r.error.message };
  }
  return { ok: true, value: buildWordReport(input) };
}
