import { fail, isObj } from "../internal/util.ts";
import type { Query, QueryExpr, Result } from "../types.ts";

/** An entry and the MSAs (analyses) of it that a lookup matched. */
export interface MsaMatch {
  entryId: string;
  msaIds: string[];
  /** False when none of these is a stem's analysis: the gloss is an affix's alone. */
  stem?: boolean;
}

/**
 * What the host knows about the project's lexicon. `ProjectIndex` (packages/fieldworks) satisfies it,
 * so the engine never reads a `.fwdata`. The lookups follow Motif's: per analysis (MSA), glosses in the
 * analysis writing systems, categories including their sub-categories.
 */
export interface Lexicon {
  msasByGloss(gloss: string): MsaMatch[];
  stemMsasByCategory(category: string): MsaMatch[];
  /** The other meaning a bare token has in Motif: a morph kind or an inflection class's name. */
  classToken(token: string): "kind" | "inflection-class" | undefined;
  /** The entry that owns a source form (MoForm guid), as an untraced reading names its morphs; undefined when none does. */
  entryOfForm(formId: string): string | undefined;
}

export interface ResolvedToken {
  token: string;
  kind: "gloss" | "category";
  entries: number;
  msas: number;
}

/** A query resolved against the lexicon: what reaches the screen, what each token became, and the MSA limits. */
export interface ResolvedQuery {
  query: unknown;
  resolved: ResolvedToken[];
  restrict: MsaRestriction;
  /** A word class, or a meaning a stem has, was looked up: the FieldWorks project's entries answer it, no Added stem. */
  byStem?: true;
}

/** Entries (lowercase ids) whose matches are limited to these MSAs (lowercase ids): the analyses the gloss or category named. */
export type MsaRestriction = ReadonlyMap<string, ReadonlySet<string>>;

const CATEGORY = /^root\.class:(.*)$/;
// Anything else with a colon is a Motif spelling the screen cannot take (form:, text:, ...); the
// compiler refuses it with its own message. A bare token is a Motif class token.
const PLAIN = /^[^:]+$/;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Motif has no gloss or category node. It spells them as morph items: `root.class:CATEGORY` (a stem in a
 * category or one below it) and a class token such as `AV` (the gloss of an analysis). The `screen` serve op
 * marks objects by id only, so the host resolves those items with the project's lexicon to `entry:` ids,
 * and the search then keeps only analyses that use the matched MSAs (`restrict`), as Motif's per-analysis
 * test does. The query that reaches the screen is still a plain motif.query.v2 `morph` query.
 *
 * Items already spelled `entry:`, `msa:` or anything else pass through for `compileQuery` to accept or
 * refuse; a bare guid is an id in Motif, not a gloss, so it passes through too. A token that matches
 * nothing is `no_match`, never an empty search. A bare token Motif also reads as a morph kind or an
 * inflection class is refused (`unsupported_query`): resolving only its gloss meaning would answer a
 * narrower question than Motif. `addedStems` words the `no_match` for a project whose Added stems the lexicon lacks.
 */
export function resolveQuery(
  q: unknown,
  lexicon: Lexicon,
  addedStems?: ReadonlySet<string>,
): Result<ResolvedQuery> {
  let byStem = false;
  const none = (query: unknown) => ({
    ok: true as const,
    value: {
      query,
      resolved: [] as ResolvedToken[],
      restrict: new Map() as MsaRestriction,
    },
  });
  if (!isObj(q) || q.where === undefined) return none(q);
  const where = q.where;
  const branches: unknown[] = isObj(where) && Array.isArray(where.or) ? where.or : [where];
  const out: unknown[] = [];
  const resolved: ResolvedToken[] = [];
  const restrict = new Map<string, Set<string>>();
  const seen = new Set<string>();
  const unrestricted = new Set<string>();
  for (const b of branches) {
    const morph =
      isObj(b) && typeof b.morph === "string" && Object.keys(b).length === 1 ? b.morph : undefined;
    if (morph === undefined) {
      out.push(b);
      continue;
    }
    const restricted = /^entry:([^:]+):([^:]+)$/.exec(morph);
    if (restricted) {
      const entryId = restricted[1] as string;
      const msaId = restricted[2] as string;
      const key = entryId.toLowerCase();
      const set = restrict.get(key) ?? new Set<string>();
      set.add(msaId.toLowerCase());
      restrict.set(key, set);
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ morph: `entry:${entryId}` });
      }
      continue;
    }
    const explicit = /^entry:(.+)$/.exec(morph);
    if (explicit) {
      const key = (explicit[1] as string).toLowerCase();
      unrestricted.add(key);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(b);
      }
      continue;
    }
    const cat = CATEGORY.exec(morph);
    const isGloss = !cat && PLAIN.test(morph) && !GUID.test(morph.trim());
    if (!cat && !isGloss) {
      out.push(b);
      continue;
    }
    const token = (cat ? (cat[1] as string) : morph).trim();
    if (token === "") {
      return fail("bad_request", `${morph}: the ${cat ? "category" : "gloss"} is empty`);
    }
    if (isGloss) {
      const other = lexicon.classToken(token);
      if (other) {
        return fail(
          "unsupported_query",
          `${JSON.stringify(token)} is also ${other === "kind" ? "a morph kind" : "an inflection class"} in Motif's morph query, which vern cannot search; use entry: or msa: ids, or a gloss that is not also a class`,
        );
      }
    }
    const matches = cat ? lexicon.stemMsasByCategory(token) : lexicon.msasByGloss(token);
    if (matches.length === 0) {
      const none = cat
        ? `no stem has the category ${JSON.stringify(token)} or one below it`
        : `no analysis has the gloss ${JSON.stringify(token)} in an analysis writing system`;
      return fail(
        "no_match",
        addedStems?.size
          ? `${none} in the FieldWorks project. Stems you added in Vern are not searched by word class or meaning yet: pick the stem from the list`
          : none,
      );
    }
    byStem ||= cat !== null || matches.some((m) => m.stem !== false);
    resolved.push({
      token,
      kind: cat ? "category" : "gloss",
      entries: matches.length,
      msas: matches.reduce((n, m) => n + m.msaIds.length, 0),
    });
    for (const m of matches) {
      const key = m.entryId.toLowerCase();
      const set = restrict.get(key) ?? new Set<string>();
      for (const id of m.msaIds) set.add(id.toLowerCase());
      restrict.set(key, set);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ morph: `entry:${m.entryId}` });
    }
  }
  // An entry named outright is searched whole, whatever a gloss or category also said about it.
  for (const id of unrestricted) restrict.delete(id);
  const query = { ...q, where: out.length === 1 ? out[0] : { or: out } };
  return {
    ok: true,
    value: { query, resolved, restrict, ...(byStem ? { byStem: true as const } : {}) },
  };
}

const isQueryExpr = (v: unknown): v is QueryExpr =>
  isObj(v) &&
  (typeof v.morph === "string" || (Array.isArray(v.or) && v.or.every((x) => isQueryExpr(x))));

/**
 * The text a person types: a JSON query (starts with `{`), or `|`-separated morph items such as
 * `entry:ID | msa:ID | AV | root.class:Verb`, taken as an `or` of `morph` nodes over wordforms.
 */
export function parseQueryText(text: string): Result<Query> {
  const t = text.trim();
  if (t === "") return fail("bad_request", "the query is empty");
  if (t.startsWith("{")) {
    try {
      const v: unknown = JSON.parse(t);
      if (!isObj(v)) return fail("bad_request", "the query JSON must be an object");
      if (v.version !== "motif.query.v2")
        return fail("bad_request", "query.version must be motif.query.v2");
      if (v.from !== "wordforms") return fail("bad_request", 'query.from must be "wordforms"');
      if (v.where !== undefined && !isQueryExpr(v.where)) {
        return fail("bad_request", "query.where must be a morph or an or of them");
      }
      return {
        ok: true,
        value: { version: v.version, from: v.from, ...(v.where && { where: v.where }) },
      };
    } catch (e) {
      return fail("bad_request", `the query is not valid JSON: ${(e as Error).message}`);
    }
  }
  const items = t.split("|").map((s) => s.trim());
  if (items.some((s) => s === "")) return fail("bad_request", "an item between | is empty");
  const nodes = items.map((morph) => ({ morph }));
  return {
    ok: true,
    value: {
      version: "motif.query.v2",
      from: "wordforms",
      where: nodes.length === 1 ? (nodes[0] as { morph: string }) : { or: nodes },
    },
  };
}
