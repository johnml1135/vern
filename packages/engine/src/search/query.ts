import type { Analysis, EngineError, Morph, Result } from "../types.ts";

/** One object of a `pangloss screen --query` query (screen.md, "Kinds and ids"). */
export interface ScreenObject {
  kind: string;
  id?: string;
}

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

const MORPH = /^(entry|msa):(.+)$/;

function compileMorph(node: unknown): Result<ScreenObject> {
  if (!isObj(node) || typeof node.morph !== "string" || Object.keys(node).length !== 1) {
    return unsupported("only or and morph nodes are supported");
  }
  const m = MORPH.exec(node.morph);
  if (!m) {
    return unsupported(
      `morph ${JSON.stringify(node.morph)}: only entry:ID and msa:ID can be screened; form:, root:, class tokens and bare guids are not supported`,
    );
  }
  return { ok: true, value: { kind: m[1] === "entry" ? "root" : "affix", id: m[2] as string } };
}

/**
 * Turns a Query (typed or parsed JSON) into the ORed objects of one screen query: `entry:` is a
 * screen `root`, `msa:` an `affix`. `where` is a `morph` or an `or` of them.
 */
export function compileQuery(q: unknown): Result<ScreenObject[]> {
  if (!isObj(q) || q.version !== "motif.query.v2")
    return bad("query.version must be motif.query.v2");
  if (q.from !== "wordforms") return unsupported("only from: wordforms is supported");
  if (q.where === undefined) return unsupported("where is required: a search needs a morph");
  const where = q.where;
  const branches: unknown[] = isObj(where) && Array.isArray(where.or) ? where.or : [where];
  if (branches.length === 0) return unsupported("or needs at least one morph");
  const out: ScreenObject[] = [];
  for (const b of branches) {
    const r = compileMorph(b);
    if (!r.ok) return r;
    out.push(r.value);
  }
  return { ok: true, value: out };
}

const same = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();

/** Whether a morph is the queried object: a root by its entry, an affix by its MSA or inflection type. */
export function morphMatches(
  m: Morph,
  o: ScreenObject,
  restrict?: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (o.kind === "root") {
    if (!same(m.entryId, o.id)) return false;
    const only = restrict?.get((o.id as string).toLowerCase());
    return only === undefined || only.has(m.msaId.toLowerCase());
  }
  if (o.kind === "affix") return same(m.msaId, o.id) || same(m.inflTypeId, o.id);
  return false;
}

export const matchingAnalyses = (
  analyses: Analysis[],
  objects: ScreenObject[],
  restrict?: ReadonlyMap<string, ReadonlySet<string>>,
): Analysis[] =>
  analyses.filter((a) => a.morphs.some((m) => objects.some((o) => morphMatches(m, o, restrict))));

export type { EngineError };
