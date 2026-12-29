import { isObj } from "../internal/util.ts";
import type { Query, QueryExpr, Result } from "../types.ts";

const fail = <T>(code: string, message: string): Result<T> => ({
  ok: false,
  error: { code, message },
});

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
