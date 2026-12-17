import type { CodeExtractors } from "@vern/extract";
import { inBackground } from "../engine.ts";
import { chooseGrammar, type LanguageSources } from "../language/index.ts";
import type { Result } from "../types.ts";
import {
  type Extracted,
  extractFiles,
  type ReadError,
  type SourceFile,
  type VernacularFilter,
  type WordRouting,
} from "../words/index.ts";
import { type FoundWordforms, findWordformsIn, routeSpans } from "./occurrences.ts";
import { DEFAULT_MAX_WORDFORMS } from "./workspace.ts";

/** The wordforms of the spans that go to one project, or to none (`project` undefined). */
export interface WordformGroup {
  /** The project (pool key) whose grammar covers these spans; undefined for spans no project covers. */
  project: string | undefined;
  /** As written, with where each occurs; capped per word and (`maxWordforms`) in all. */
  wordforms: FoundWordforms["wordforms"];
}

export interface WorkspaceWords {
  groups: WordformGroup[];
  /** Files with no extractor, and files that failed. */
  skipped: string[];
  readErrors: ReadError[];
  /** Distinct wordforms left out because the shared cap was spent. */
  truncated: number;
  /** Spans no project covers, per file (also in the `project: undefined` group as words, when a segmenter could read them). */
  unrouted: Map<string, number>;
  /** The files this scan read (paths), whether or not they held words. */
  filesRead: ReadonlySet<string>;
  /** Files the file limits left out before the scan (they are not in `filesRead`). */
  filesOmitted: number;
}

export interface WorkspaceWordsOptions {
  routing: Omit<WordRouting, "sources"> & { sources(file: SourceFile): LanguageSources };
  code?: CodeExtractors;
  signal?: AbortSignal;
  /**
   * Distinct wordforms kept in all groups together; default `DEFAULT_MAX_WORDFORMS`. When more are found, the
   * most frequent are kept (first seen breaks a tie), never just the first in file order (#220).
   */
  maxWordforms?: number;
  /** Files the file limits left out before this scan, carried on the result so a count can name its denominator. */
  omittedFiles?: number;
  maxOccurrences?: number;
}

/**
 * The distinct wordforms of the files per project, each span routed by `chooseGrammar` (the rule search
 * and hover use), with spans no project covers read by the default (else first) project's segmenter into
 * a group of their own. One extraction serves every group; the wordform cap is shared, like routed search.
 */
export async function workspaceWordforms(
  files: SourceFile[],
  opts: WorkspaceWordsOptions,
): Promise<Result<WorkspaceWords>> {
  const { routing } = opts;
  const extracted: Extracted[] = await extractFiles(files, {
    ...(opts.code ? { code: opts.code } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (opts.signal?.aborted)
    return { ok: false, error: { code: "cancelled", message: "word scan cancelled" } };
  // No language (an fwmd file's unmarked text) goes to no grammar.
  const choose = (languages: readonly string[]) =>
    languages.length === 0
      ? undefined
      : chooseGrammar(languages, routing.catalog, routing.defaultProject)?.project;
  const spans = routeSpans(extracted, { sources: routing.sources, choose });
  const groups: WordformGroup[] = [];
  let truncated = 0;
  const skipped: string[] = [];
  const readErrors: ReadError[] = [];
  const carrier = routing.defaultProject ?? routing.catalog[0]?.project;
  const targets: (string | undefined)[] = [
    ...spans.projects,
    ...(spans.unrouted.size > 0 && carrier ? [undefined] : []),
  ];
  for (const project of targets) {
    if (opts.signal?.aborted)
      return { ok: false, error: { code: "cancelled", message: "word scan cancelled" } };
    const seg = await routing.segmenterOf(project ?? (carrier as string));
    if (!seg.ok) return seg;
    const vernacular: VernacularFilter = {
      tags: project ? (routing.catalog.find((c) => c.project === project)?.vernacular ?? []) : [],
      sources: routing.sources,
      accepts: (languages) => choose(languages) === project,
    };
    const found = await findWordformsIn(extracted, {
      segmenter: inBackground(seg.value),
      vernacular,
      ...(opts.maxOccurrences === undefined ? {} : { maxOccurrences: opts.maxOccurrences }),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (opts.signal?.aborted)
      return { ok: false, error: { code: "cancelled", message: "word scan cancelled" } };
    // The same files are read for every group: what could not be extracted is the same each time and counted once;
    // a segmentation failure belongs to that group's segmenter, so it is kept from every group (once per file).
    if (groups.length === 0) skipped.push(...found.skipped);
    for (const e of found.errors)
      if (!readErrors.some((x) => x.path === e.path && x.message === e.message)) readErrors.push(e);
    groups.push({ project, wordforms: found.wordforms });
  }
  // The cap is shared fairly: one word from each group in turn, so an early project cannot starve a later one.
  let budget = opts.maxWordforms ?? DEFAULT_MAX_WORDFORMS;
  const kept = groups.map((): FoundWordforms["wordforms"] => new Map());
  // Most frequent first (a stable sort keeps first-seen order among equals), so a cut drops the rarest words.
  const iters = groups.map((g) =>
    [...g.wordforms.entries()].sort((a, b) => b[1].count - a[1].count)[Symbol.iterator](),
  );
  for (let live = groups.length; live > 0 && budget > 0; ) {
    live = 0;
    for (const [i, it] of iters.entries()) {
      if (budget <= 0) break;
      const n = it.next();
      if (n.done) continue;
      live++;
      budget--;
      kept[i]?.set(n.value[0], n.value[1]);
    }
  }
  for (const [i, g] of groups.entries()) {
    truncated += g.wordforms.size - (kept[i]?.size ?? 0);
    g.wordforms = kept[i] ?? new Map();
  }
  return {
    ok: true,
    value: {
      groups,
      skipped,
      readErrors,
      truncated,
      unrouted: spans.unrouted,
      filesRead: new Set(files.map((f) => f.path)),
      filesOmitted: opts.omittedFiles ?? 0,
    },
  };
}

/**
 * A scan brought up to date after some files changed: `fresh` is `workspaceWordforms` over just the files that
 * still exist among `changed` (a deleted file is simply absent). Everything the old scan knew about `changed` is
 * dropped first, then `fresh` is merged in, so counts and per-file counts stay exact. Places per word are the kept
 * ones (at most `maxOccurrences`); a word that lost places to the edit may show fewer than it could. The wordform
 * cap applies again and `truncated` adds what the merge cut. Undefined when the old scan was already cut by the
 * cap (`truncated > 0`): only a full read counts exactly then.
 */
export function patchWorkspaceWords(
  base: WorkspaceWords,
  fresh: WorkspaceWords,
  changed: ReadonlySet<string>,
  opts: { maxWordforms?: number; maxOccurrences?: number } = {},
): WorkspaceWords | undefined {
  // Once the cap has cut words, a cut word that a changed file mentions would come back with only that file's
  // count and `truncated` would grow on every patch: counts are exact only below the cap, so read everything.
  if (base.truncated > 0) return undefined;
  const maxOcc = opts.maxOccurrences ?? 100;
  let budget = opts.maxWordforms ?? DEFAULT_MAX_WORDFORMS;
  let truncated = base.truncated;
  const groups = new Map<string | undefined, FoundWordforms["wordforms"]>();
  for (const g of base.groups) {
    const kept: FoundWordforms["wordforms"] = new Map();
    for (const [word, occ] of g.wordforms) {
      let entry = occ;
      let touched = false;
      for (const p of occ.perFile.keys())
        if (changed.has(p)) {
          touched = true;
          break;
        }
      if (touched) {
        const perFile = new Map([...occ.perFile].filter(([p]) => !changed.has(p)));
        if (perFile.size === 0) continue;
        entry = {
          occurrences: occ.occurrences.filter((o) => !changed.has(o.path)),
          count: [...perFile.values()].reduce((a, b) => a + b, 0),
          perFile,
        };
      }
      kept.set(word, entry);
      budget--;
    }
    groups.set(g.project, kept);
  }
  for (const g of fresh.groups) {
    const target = groups.get(g.project) ?? new Map();
    groups.set(g.project, target);
    for (const [word, occ] of g.wordforms) {
      const old = target.get(word);
      if (!old) {
        if (budget <= 0) {
          truncated++;
          continue;
        }
        budget--;
        target.set(word, occ);
        continue;
      }
      target.set(word, {
        occurrences: [...old.occurrences, ...occ.occurrences].slice(0, maxOcc),
        count: old.count + occ.count,
        perFile: new Map([...old.perFile, ...occ.perFile]),
      });
    }
  }
  return {
    groups: [...groups]
      .filter(([, wordforms]) => wordforms.size > 0)
      .map(([project, wordforms]) => ({ project, wordforms })),
    skipped: [...base.skipped.filter((p) => !changed.has(p)), ...fresh.skipped],
    readErrors: [...base.readErrors.filter((e) => !changed.has(e.path)), ...fresh.readErrors],
    truncated,
    unrouted: new Map([...[...base.unrouted].filter(([p]) => !changed.has(p)), ...fresh.unrouted]),
    filesRead: new Set([...[...base.filesRead].filter((p) => !changed.has(p)), ...fresh.filesRead]),
    filesOmitted: base.filesOmitted,
  };
}
