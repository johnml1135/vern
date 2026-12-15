// Host side of the Guide's example checks (#14): wires the engine and the project index into the
// pure checks of @vern/fwmd. Read only; nothing here writes a Guide or a project. No `vscode` import.
import type { CatalogProject, PanGlossEngine } from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import {
  type AnalysisLike,
  checkInterlinears,
  type ExampleDeps,
  type FwmdDocument,
  type GuideChecks,
} from "@vern/fwmd";
import { projectFor } from "./guide-routing.ts";

type IndexLike = Pick<ProjectIndex, "entryIds" | "entry">;

const key = (s: string) =>
  s
    .normalize("NFC")
    .toLowerCase()
    .replace(/[-=~*]/g, "")
    .trim();

const indexes = new WeakMap<object, (m: string) => ReadonlySet<string>>();
const NONE: ReadonlySet<string> = new Set();

/**
 * The ids a cited form resolves to (by form text through the index, not by a linked GUID: an fwmd example carries
 * no links): for every form of every lexical entry (lexeme form, citation form, headword,
 * allomorphs, in any writing system), the entry id, the allomorph id and the entry's MSA ids, keyed without hyphens,
 * equals signs or case as Motif does (ADR 0005 D10). An allomorph and its entry share an id, so a cited allomorph
 * matches the engine's morph of the owning entry. A homograph form resolves to every entry that has it, and a morph
 * of any of them matches (any-of). Built once per index.
 */
export function formIds(index: IndexLike): (m: string) => ReadonlySet<string> {
  const cached = indexes.get(index);
  if (cached) return cached;
  const forms = new Map<string, Set<string>>();
  const add = (form: string, ids: Iterable<string>) => {
    const k = key(form);
    if (k === "") return;
    const set = forms.get(k) ?? new Set<string>();
    forms.set(k, set);
    for (const id of ids) set.add(id);
  };
  for (const id of index.entryIds()) {
    const e = index.entry(id);
    if (!e) continue;
    const own = [e.id, ...e.senses.flatMap((s) => (s.msaId ? [s.msaId] : []))];
    for (const ms of [e.headword, e.citationForm, e.lexemeForm])
      for (const v of Object.values(ms ?? {})) add(v, own);
    for (const a of e.allomorphs) for (const v of Object.values(a.form)) add(v, [...own, a.id]);
  }
  const lookup = (m: string) => forms.get(key(m)) ?? NONE;
  indexes.set(index, lookup);
  return lookup;
}

export interface GuideCheckDeps {
  /** The projects an example may belong to (the open project, then `vern.grammarProjects`); empty when none is open. */
  catalog: readonly CatalogProject[];
  /** The open project: takes an example with no language and wins a tie. */
  defaultProject?: string | undefined;
  /** A project's engine only when it is already loaded, never one that is started, downloaded or prompted for. Reuse of verdicts is its concern (CachingEngine). */
  loadedEngine(project: string): Pick<PanGlossEngine, "analyze"> | undefined;
  indexOf(project: string): IndexLike | undefined;
  isCurrent?: () => boolean;
  /** Passed to every engine call: aborting it (an edit, a close) cancels the request in PanGloss. */
  signal?: AbortSignal;
}

/**
 * Checks each example against the project for its language (#95): the word line's writing systems, else the
 * Guide's vernacular, through `chooseGrammar` like search. An example no project covers is reported as such,
 * never checked against the open project's grammar.
 */
export function runGuideChecks(doc: FwmdDocument, deps: GuideCheckDeps): Promise<GuideChecks> {
  return checkInterlinears(doc, {
    unavailable: deps.catalog.length > 0 ? "engine-not-loaded" : "no-project",
    forExample: (languages): ExampleDeps => {
      if (deps.catalog.length === 0) return { unavailable: "no-project" };
      const project = projectFor(languages, deps.catalog, deps.defaultProject);
      if (!project) return { unavailable: "no-grammar" };
      const engine = deps.loadedEngine(project);
      const index = deps.indexOf(project);
      return {
        scope: project,
        ...(engine
          ? {
              analyze: (w: string) =>
                engine.analyze(w, {
                  detail: "full",
                  ...(deps.signal ? { signal: deps.signal } : {}),
                }),
            }
          : { unavailable: "engine-not-loaded" as const }),
        ...(index ? { idsOf: formIds(index) } : {}),
      };
    },
    ...(deps.isCurrent ? { isCurrent: deps.isCurrent } : {}),
  });
}

export type { AnalysisLike };

/** What the previewed working copy is, as `guide.current` last sent it. */
export interface ShownWorkingCopy {
  document: FwmdDocument;
  revision: number;
  uri: string;
}

/**
 * The host's `guide.checks`: answers only for the working copy and revision the view rendered, skips the engine when the
 * Guide has no interlinear example, and stops (returns undefined) when the buffer moves on during the run.
 */
export async function guideChecksReply(
  req: { revision: number; uri: string },
  shown: ShownWorkingCopy | undefined,
  live: () => { uri: string; version: number } | undefined,
  deps: Omit<GuideCheckDeps, "isCurrent">,
): Promise<{ revision: number; uri: string; checks: GuideChecks } | undefined> {
  const same = () => {
    const l = live();
    return (
      shown !== undefined &&
      l?.version === req.revision &&
      l.uri === req.uri &&
      shown.revision === req.revision &&
      shown.uri === req.uri
    );
  };
  if (!shown || !same()) return undefined;
  const checks = await runGuideChecks(shown.document, { ...deps, isCurrent: same });
  return checks.state === "cancelled"
    ? undefined
    : { revision: req.revision, uri: req.uri, checks };
}
