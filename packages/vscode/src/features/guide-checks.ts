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
 * The ids a cited form resolves to: for every form of every lexical entry (lexeme form, citation form, headword,
 * allomorphs, in any writing system), the entry id, the allomorph id and the entry's MSA ids, keyed without hyphens,
 * equals signs or case as Motif does (ADR 0005 D10). An allomorph and its entry share an id, so a cited allomorph
 * matches the engine's morph of the owning entry. Built once per index.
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

export interface GuideCheckDeps {
  /** A loaded engine, never one that is started, downloaded or prompted for. */
  engine: Pick<PanGlossEngine, "analyze"> | undefined;
  index: IndexLike | undefined;
  /** Identifies the loaded grammar for the cache. */
  grammarKey?: string | undefined;
  cache?: VerdictCache;
  isCurrent?: () => boolean;
}

export function runGuideChecks(doc: FwmdDocument, deps: GuideCheckDeps): Promise<GuideChecks> {
  const { engine, index } = deps;
  const memo =
    engine && deps.cache && deps.grammarKey ? deps.cache.for(deps.grammarKey) : undefined;
  return checkInterlinears(doc, {
    ...(engine
      ? {
          analyze: async (w: string) => {
            const hit = memo?.get(w);
            if (hit) return hit;
            const r = await engine.analyze(w, { detail: "full" });
            // An error is not a verdict on the word; ask again next time.
            if (r.ok) memo?.set(w, r);
            return r;
          },
        }
      : { unavailable: index ? ("engine-not-loaded" as const) : ("no-project" as const) }),
    ...(index ? { idsOf: formIds(index) } : {}),
    ...(deps.isCurrent ? { isCurrent: deps.isCurrent } : {}),
  });
}

export type { AnalysisLike };
