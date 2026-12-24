import { isAbsolute, relative, sep } from "node:path";
import {
  buildWordCountsTsv,
  buildWordReport,
  type EngineError,
  type EngineState,
  type MorphemeWord,
  type ReportInput,
  type ReportLanguage,
  type ReportProvenance,
  type Result,
  type StreamProgress,
  type WorkspaceOutcome,
  type WorkspaceWords,
} from "@vern/engine";
import type { SharedScan, WordsController, WordsDeps, WordsView } from "./words-controller.ts";
import { bucketName, bucketText } from "./words-why.ts";

/** What `provenanceOf` reads of one loaded project: its engine's ready state and the lists that change its verdicts. */
export interface ProvenanceProject {
  name: string;
  /** The engine's state; only a ready engine has checked words. */
  state: EngineState | undefined;
  /** Per workspace folder: the ignored and accepted words, and the Added stems, of the project's default language. */
  lists: { folder: string; lang: string; listed: number; stems: number | undefined }[];
}

/**
 * The report's Provenance section from what the host read (#223): only projects whose engine is ready are listed
 * (a project that was never loaded, or was evicted, checked no word), each with its grammar id, config hash and
 * PanGloss version; a ready engine that reports no grammar id says so rather than leaving it out.
 */
export function provenanceOf(input: {
  projects: readonly ProvenanceProject[];
  limits: { wordforms: number; files: number; fileSizeMB: number };
}): ReportProvenance {
  const grammars: ReportProvenance["grammars"][number][] = [];
  const settings = [
    `Limits in force: vern.words.maxWordforms ${input.limits.wordforms}, vern.search.maxFiles ${input.limits.files}, vern.search.maxFileSizeMB ${input.limits.fileSizeMB}.`,
  ];
  for (const p of input.projects) {
    if (p.state?.kind !== "ready") continue;
    const engine = [
      p.state.engine?.version,
      p.state.engine?.build ? `build ${p.state.engine.build}` : undefined,
    ]
      .filter(Boolean)
      .join(" ");
    grammars.push({
      name: p.name,
      grammarId: p.state.grammar?.grammarId ?? "not reported by this PanGloss",
      ...(p.state.grammar?.configHash ? { configHash: p.state.grammar.configHash } : {}),
      ...(engine ? { engine } : {}),
    });
    for (const l of p.lists)
      settings.push(
        `${p.name} (${l.lang}) in ${l.folder}: ${l.listed} ignored or accepted ${l.listed === 1 ? "word" : "words"} (.pangloss word lists), ${
          l.stems === undefined
            ? "Added stems unreadable"
            : `${l.stems} Added ${l.stems === 1 ? "stem" : "stems"}`
        }.`,
      );
  }
  return { grammars, settings };
}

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
  run(
    signal: AbortSignal,
    /** Told as the search goes (#282): words screened, then the survivors parsed. */
    onProgress?: (p: StreamProgress) => void,
  ): Promise<Result<{ confirmed: MorphemeWord[]; maybe: number; addedStemsUnsearched?: true }>>;
}

/** What the word report's notification says while the morpheme search runs: the survivors parsed so far, once there are any. */
export function morphemeProgressText(p: StreamProgress): string {
  const n = (x: number) => x.toLocaleString("en");
  if (p.confirming)
    return `Parsing the words that may use the morpheme, ${n(p.confirming.done)} of ${n(p.confirming.total)}`;
  return `Searching for the morpheme, ${n(p.screened)} of ${n(p.wordforms)} words screened`;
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
  /** The grammars and settings the verdicts came from, read when the report is made (#223). */
  provenance?(): Promise<ReportProvenance>;
  /** Called as the morpheme search advances (#282). */
  onMorphemeProgress?(p: StreamProgress): void;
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
    filesRead: new Set([...scan.filesRead].filter(keep)),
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
  addedStemsUnsearched?: true;
} {
  return {
    ...(outcome.addedStemsUnsearched ? { addedStemsUnsearched: true as const } : {}),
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
          // PanGloss's own verdict, worded as the Words view words it (vern#544).
          reason: {
            label: bucketName(bucketText(w.verdict)),
            bucket: w.verdict.futureBucket ?? w.verdict.bucket,
            ...(w.verdict.ruleId ? { ruleId: w.verdict.ruleId } : {}),
          },
        };
      }),
    ),
  }));
  const scanned = controller.scanned;
  return {
    scope,
    languages,
    ...(view.coverage ? { coverage: view.coverage } : {}),
    // A scoped report's words total includes the workspace's cut words, which may be in other folders.
    ...(view.coverage && scope !== "workspace" && view.truncated > 0
      ? { coverageWordsAtMost: true }
      : {}),
    // Words the checks have not reached (a cancel or a still-running check): they have no reason yet.
    unchecked: Math.max(0, view.toCheck - view.checked),
    truncated: view.truncated,
    skippedFiles: scanned?.skipped ?? [],
    readErrors: scanned?.readErrors ?? [],
  };
}

/** The report as Markdown, and every word's counts as TSV (the Markdown lists only the first of the long lists). */
export interface GeneratedReport {
  markdown: string;
  countsTsv: string;
}

const fail = (error: EngineError): Result<GeneratedReport> => ({ ok: false, error });

/**
 * Runs the Words pipeline over a scope and formats the Markdown. A cancel during the checks gives a report of
 * the words checked so far, marked incomplete (so does a cancel during the morpheme search); a cancel while still
 * reading files gives `cancelled`. A
 * morpheme search that cannot run (no `screen`, a refused query) becomes a skipped section, not a failure.
 */
export async function generateWordReport(
  opts: WordReportOptions,
): Promise<Result<GeneratedReport>> {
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
  const provenance = await opts.provenance?.();
  const input: ReportInput = {
    ...reportInputOf(controller, opts.scope),
    ...(provenance ? { provenance } : {}),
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
      : await opts.morpheme.run(opts.signal, opts.onMorphemeProgress);
    if (!r.ok && r.error.code === "cancelled" && !input.incomplete)
      input.incomplete = "cancelled during the morpheme search";
    input.morpheme = r.ok
      ? { query: opts.morpheme.query, ...r.value }
      : { query: opts.morpheme.query, skipped: r.error.message };
  }
  return {
    ok: true,
    value: { markdown: buildWordReport(input), countsTsv: buildWordCountsTsv(input) },
  };
}

/**
 * The save target a caller gave, honoured only in the extension's Test mode (vern#544): a command argument must not let
 * another extension write a file without the person's dialog.
 */
export function honouredTarget<T>(testMode: boolean, given: T | undefined): T | undefined {
  return testMode ? given : undefined;
}
