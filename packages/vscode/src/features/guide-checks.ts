// Host side of the Guide's example checks (#14): wires the engine and the project index into the
// pure checks of @vern/fwmd. Read only; nothing here writes a Guide or a project. No `vscode` import.
import type { PanGlossEngine } from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import {
  type AnalysisLike,
  checkInterlinears,
  type FwmdDocument,
  type GuideChecks,
} from "@vern/fwmd";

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

type Verdict = Awaited<ReturnType<Pick<PanGlossEngine, "analyze">["analyze"]>>;

/** Verdicts per grammar and word, so a one-letter edit does not parse the Guide's words again. */
export class VerdictCache {
  readonly #byGrammar = new Map<string, Map<string, Verdict>>();
  static readonly LIMIT = 5000;

  for(grammar: string): Map<string, Verdict> {
    const m = this.#byGrammar.get(grammar) ?? new Map<string, Verdict>();
    this.#byGrammar.set(grammar, m);
    if (m.size > VerdictCache.LIMIT) m.clear();
    return m;
  }

  clear(): void {
    this.#byGrammar.clear();
  }
}

const FINISHED = ["ok", "no-parse", "invalid-shape"];

/**
 * The cache key: the grammar the engine reports (its id and config hash change when the project, the settings or the
 * roots store change what it parses), plus the cached copy's path.
 */
function cacheKey(engine: NonNullable<GuideCheckDeps["engine"]>, path: string | undefined): string {
  const st = engine.state;
  const g = st?.kind === "ready" ? st.grammar : undefined;
  return `${path ?? ""}|${g?.grammarId ?? ""}|${g?.configHash ?? ""}`;
}

export interface GuideCheckDeps {
  /** A loaded engine, never one that is started, downloaded or prompted for. */
  engine: (Pick<PanGlossEngine, "analyze"> & Partial<Pick<PanGlossEngine, "state">>) | undefined;
  index: IndexLike | undefined;
  /** Identifies the loaded grammar for the cache. */
  grammarKey?: string | undefined;
  cache?: VerdictCache;
  isCurrent?: () => boolean;
}

export function runGuideChecks(doc: FwmdDocument, deps: GuideCheckDeps): Promise<GuideChecks> {
  const { engine, index } = deps;
  const memo = engine && deps.cache ? deps.cache.for(cacheKey(engine, deps.grammarKey)) : undefined;
  return checkInterlinears(doc, {
    ...(engine
      ? {
          analyze: async (w: string) => {
            const hit = memo?.get(w);
            if (hit) return hit;
            const r = await engine.analyze(w, { detail: "full" });
            // An error, a capped parse or an unfinished one is not a verdict on the word; ask again next time.
            if (r.ok && !r.value.capped && FINISHED.includes(r.value.status)) memo?.set(w, r);
            return r;
          },
        }
      : { unavailable: index ? ("engine-not-loaded" as const) : ("no-project" as const) }),
    ...(index ? { idsOf: formIds(index) } : {}),
    ...(deps.isCurrent ? { isCurrent: deps.isCurrent } : {}),
  });
}

export type { AnalysisLike };

/** What the previewed draft is, as `guide.current` last sent it. */
export interface ShownDraft {
  document: FwmdDocument;
  revision: number;
  uri: string;
}

/**
 * The host's `guide.checks`: answers only for the draft and revision the view rendered, skips the engine when the
 * Guide has no interlinear example, and stops (returns undefined) when the buffer moves on during the run.
 */
export async function guideChecksReply(
  req: { revision: number; uri: string },
  shown: ShownDraft | undefined,
  live: () => { uri: string; version: number } | undefined,
  deps: Omit<GuideCheckDeps, "engine" | "isCurrent"> & { engine: () => GuideCheckDeps["engine"] },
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
  const hasExamples = shown.document.blocks.some((b) => b.kind === "interlinear");
  const { engine, ...rest } = deps;
  const checks = await runGuideChecks(shown.document, {
    ...rest,
    engine: hasExamples ? engine() : undefined,
    isCurrent: same,
  });
  return checks.state === "cancelled"
    ? undefined
    : { revision: req.revision, uri: req.uri, checks };
}
