import type { Analysis, EngineError, Morph, QueryExpr, Result } from "../types.ts";

/** One object of a `pangloss screen --query` query (screen.md, "Kinds and ids"). */
export interface ScreenObject {
  kind: string;
  id?: string;
}

// Kinds the screen follows. Others answer `mark.unfollowable.*` or `mark.unknown-kind`, so they are
// refused here instead of costing a run that can only say `undecided`.
const KINDS = new Set([
  "root",
  "affix",
  "compound-rule",
  "compound-default",
  "phon-rule",
  "natural-class",
  "environment",
  "feature",
]);

const unsupported = <T>(message: string): Result<T> => ({
  ok: false,
  error: { code: "unsupported_query", message },
});
const bad = <T>(message: string): Result<T> => ({
  ok: false,
  error: { code: "bad_request", message },
});

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** One `and` branch: `target-kind eq K` plus (except for compound-default) `target eq|in ids`. */
function compileBranch(node: QueryExpr): Result<ScreenObject[]> {
  const preds: QueryExpr[] = [];
  const flat = (n: unknown): string | undefined => {
    if (!isObj(n)) return "a predicate must be an object";
    if ("and" in n && Array.isArray(n.and)) {
      for (const c of n.and) {
        const e = flat(c);
        if (e) return e;
      }
      return undefined;
    }
    if ("or" in n) return "or under and is not supported; put the or at the top";
    if ("not" in n) return "not is not supported";
    preds.push(n as unknown as QueryExpr);
    return undefined;
  };
  const err = flat(node);
  if (err) return unsupported(err);
  let kind: string | undefined;
  let ids: string[] | undefined;
  for (const p of preds) {
    if (!("field" in p)) return unsupported("only and, or and field predicates are supported");
    const values = typeof p.value === "string" ? [p.value] : p.value;
    if (!Array.isArray(values) || values.some((v) => typeof v !== "string" || v === "")) {
      return unsupported(`${p.field}: value must be a non-empty string or list of them`);
    }
    if (p.field === "target-kind" && p.op === "eq" && values.length === 1) {
      if (kind !== undefined) return unsupported("target-kind given twice in one branch");
      kind = values[0];
    } else if (p.field === "target" && (p.op === "eq" || p.op === "in")) {
      if (ids !== undefined) return unsupported("target given twice in one branch");
      ids = values;
    } else {
      return unsupported(
        `${p.field} ${p.op}: only target-kind eq and target eq|in can be screened; gloss and category need their ids resolved first`,
      );
    }
  }
  if (kind === undefined) return unsupported("each branch needs target-kind eq <kind>");
  if (!KINDS.has(kind)) return unsupported(`target-kind ${kind} is not one the screen follows`);
  if (kind === "compound-default") {
    return ids ? unsupported("compound-default takes no target") : { ok: true, value: [{ kind }] };
  }
  if (!ids) return unsupported(`target-kind ${kind} needs target eq|in <id>`);
  return { ok: true, value: ids.map((id) => ({ kind, id })) };
}

/**
 * Turns a Query (typed or parsed JSON) into the ORed objects of one screen query. The screen's
 * objects are ORed, so the supported `where` is an `or` of branches, a branch being one kind and its ids.
 */
export function compileQuery(q: unknown): Result<ScreenObject[]> {
  if (!isObj(q) || q.version !== "motif.query.v2")
    return bad("query.version must be motif.query.v2");
  if (q.from !== "uses") return unsupported("only from: uses is supported");
  if (q.where === undefined) return unsupported("where is required: a search needs a target");
  const where = q.where;
  const branches: unknown[] = isObj(where) && Array.isArray(where.or) ? where.or : [where];
  if (branches.length === 0) return unsupported("or needs at least one branch");
  const out: ScreenObject[] = [];
  for (const b of branches) {
    const r = compileBranch(b as QueryExpr);
    if (!r.ok) return r;
    out.push(...r.value);
  }
  return { ok: true, value: out };
}

/** True for a kind whose use shows in an analysis' morphs, so a parse can confirm or refute it. */
export const confirmable = (o: ScreenObject): boolean => o.kind === "root" || o.kind === "affix";

const same = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();

/** Whether a morph is the queried object: a root by its entry, an affix by its MSA or inflection type. */
export function morphMatches(m: Morph, o: ScreenObject): boolean {
  if (o.kind === "root") return same(m.entryId, o.id);
  if (o.kind === "affix") return same(m.msaId, o.id) || same(m.inflTypeId, o.id);
  return false;
}

export const matchingAnalyses = (analyses: Analysis[], objects: ScreenObject[]): Analysis[] =>
  analyses.filter((a) => a.morphs.some((m) => objects.some((o) => morphMatches(m, o))));

export type { EngineError };
