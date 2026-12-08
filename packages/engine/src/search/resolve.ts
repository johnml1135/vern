import type { Query, Result } from "../types.ts";

/**
 * What the host knows about the project's lexicon. `ProjectIndex` (packages/fieldworks) satisfies it,
 * so the engine never reads a `.fwdata`.
 */
export interface Lexicon {
  /** Entries with a sense whose gloss equals this, ignoring case. */
  entriesByGloss(gloss: string): string[];
  /** Stem entries whose stem MSA's category has this name or abbreviation, ignoring case. */
  stemEntriesByCategory(category: string): string[];
}

export interface ResolvedToken {
  token: string;
  kind: "gloss" | "category";
  entries: number;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const fail = <T>(code: string, message: string): Result<T> => ({
  ok: false,
  error: { code, message },
});

const CATEGORY = /^root\.class:(.*)$/;
// Anything else with a colon is a Motif spelling the screen cannot take (form:, text:, ...); the
// compiler refuses it with its own message. A bare token is a Motif class token.
const PLAIN = /^[^:]+$/;

/**
 * Motif has no gloss or category node. It spells them as morph items: `root.class:CATEGORY` (a stem in
 * a part of speech) and a class token such as `AV` (an entry gloss). `pangloss screen` marks objects by
 * id only, so the host resolves those items to `entry:` ids with the project's lexicon and the query
 * that reaches the screen is still a plain motif.query.v2 `morph` query. Items already spelled
 * `entry:`, `msa:` or anything else pass through unchanged for `compileQuery` to accept or refuse.
 *
 * A token that matches no entry is `no_match`, never an empty search. Class and inflection-type tokens
 * are not resolved: only the gloss meaning of a bare token is.
 */
export function resolveQuery(
  q: unknown,
  lexicon: Lexicon,
): Result<{ query: unknown; resolved: ResolvedToken[] }> {
  if (!isObj(q) || q.where === undefined) return { ok: true, value: { query: q, resolved: [] } };
  const where = q.where;
  const branches: unknown[] = isObj(where) && Array.isArray(where.or) ? where.or : [where];
  const out: unknown[] = [];
  const resolved: ResolvedToken[] = [];
  const seen = new Set<string>();
  for (const b of branches) {
    const morph =
      isObj(b) && typeof b.morph === "string" && Object.keys(b).length === 1 ? b.morph : undefined;
    const cat = morph === undefined ? null : CATEGORY.exec(morph);
    const isGloss = morph !== undefined && !cat && PLAIN.test(morph);
    if (morph === undefined || (!cat && !isGloss)) {
      out.push(b);
      continue;
    }
    const token = (cat ? (cat[1] as string) : morph).trim();
    if (token === "")
      return fail("bad_request", `${morph}: the ${cat ? "category" : "gloss"} is empty`);
    const ids = cat ? lexicon.stemEntriesByCategory(token) : lexicon.entriesByGloss(token);
    if (ids.length === 0) {
      return fail(
        "no_match",
        cat
          ? `no stem entry has the category ${JSON.stringify(token)}`
          : `no entry has the gloss ${JSON.stringify(token)} (class and inflection-type tokens are not searched)`,
      );
    }
    resolved.push({ token, kind: cat ? "category" : "gloss", entries: ids.length });
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ morph: `entry:${id}` });
    }
  }
  const query: Query = {
    ...(q as unknown as Query),
    where: out.length === 1 ? (out[0] as Query["where"]) : ({ or: out } as Query["where"]),
  };
  return { ok: true, value: { query, resolved } };
}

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
      return { ok: true, value: v as unknown as Query };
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
