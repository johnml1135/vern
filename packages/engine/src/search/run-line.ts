import { fail } from "../internal/util.ts";
import type { Query, Result } from "../types.ts";

/** Shell-like words: whitespace separates, single or double quotes group, no escapes. An unclosed quote is an error. */
function words(line: string): Result<string[]> {
  const out: string[] = [];
  let cur: string | undefined;
  let quote: string | undefined;
  for (const c of line) {
    if (quote) {
      if (c === quote) quote = undefined;
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur ??= "";
    } else if (/\s/u.test(c)) {
      if (cur !== undefined) out.push(cur);
      cur = undefined;
    } else cur = (cur ?? "") + c;
  }
  if (quote) return fail("bad_request", "the run line has an unclosed quote");
  if (cur !== undefined) out.push(cur);
  return { ok: true, value: out };
}

/** Splits at top-level ` or ` (outside parentheses and double quotes; `or` is lower case, as in Motif). */
function orParts(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === "(") depth++;
    else if (!quoted && c === ")") depth--;
    else if (!quoted && depth === 0 && /^\sor\s/.test(text.slice(i, i + 4))) {
      out.push(text.slice(from, i));
      from = i + 4;
      i += 3;
    }
  }
  out.push(text.slice(from));
  return out.map((p) => p.trim());
}

/** What a Motif predicate form is called in a refusal: `seq(...)`, or its first word. */
function formName(text: string): string {
  const call = /^([A-Za-z][\w.-]*)\(/.exec(text);
  return call ? `${call[1]}(...)` : `${text.split(/\s+/)[0]} ...`;
}

const ITEM_HELP =
  'morph(...) takes one item: bare (no spaces, commas or parentheses) or between double quotes (\\" and \\\\ escape inside)';

/** Motif's RefuseSingleQuotes: a value between apostrophes is refused; an apostrophe inside or at one end is a letter. */
function refuseSingleQuotes(part: string, at: number): Result<string> | undefined {
  if (part[at] !== "'") return undefined;
  const close = part.indexOf("'", at + 1);
  if (close <= at + 1) return undefined;
  const after = part[close + 1];
  if (after === undefined || /[\s),]/.test(after)) {
    const inner = part.slice(at + 1, close);
    return fail(
      "bad_request",
      `Quote values with double quotes: "${inner}"; for a form that starts and ends with an apostrophe, write "'${inner}'".`,
    );
  }
  return undefined;
}

/** One `morph(<item>)` read as Motif's `ParseMorph` and `ReadOne` do; undefined when the text is another form. */
function morphItem(part: string): Result<string> | undefined {
  if (!part.startsWith("morph(")) return undefined;
  let i = "morph(".length;
  const space = () => {
    while (i < part.length && /\s/.test(part[i] as string)) i++;
  };
  space();
  let item = "";
  if (part[i] === '"') {
    i++;
    for (;;) {
      if (i >= part.length) return fail("bad_request", "a quote in morph(...) is never closed");
      let c = part[i++] as string;
      if (c === '"') break;
      if (c === "\\" && (part[i] === '"' || part[i] === "\\")) c = part[i++] as string;
      item += c;
    }
  } else {
    const refused = refuseSingleQuotes(part, i);
    if (refused) return refused;
    while (i < part.length && !/[\s()",]/.test(part[i] as string)) item += part[i++];
  }
  if (item === "") return fail("bad_request", "morph() needs an item");
  space();
  if (part[i] !== ")" || i !== part.length - 1) return fail("bad_request", ITEM_HELP);
  return { ok: true, value: item };
}

/**
 * Motif's `--where` is a predicate (docs/corpus-queries.md in Motif): `morph(PST)`, `seq(...)`, `form ~ "..."`,
 * `kind=alternate`, joined by and/or/not. Vern compiles the part that is its Query v2 subset: `morph(<item>)`, alone
 * or ORed. Every other form is refused by name, never reduced to something else.
 */
function predicate(text: string): Result<Query> {
  const items: string[] = [];
  for (const part of orParts(text)) {
    if (/^not\s|\)\s+(?:and|not)\s/.test(part))
      return fail(
        "unsupported_query",
        "--where and/not is not supported in Vern; only morph(<item>), alone or joined by or",
      );
    const item = morphItem(part);
    if (!item)
      return fail(
        "unsupported_query",
        `--where ${formName(part)} is not supported in Vern; only morph(<item>), alone or joined by or`,
      );
    if (!item.ok) return item;
    items.push(item.value);
  }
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

/**
 * The query of a `motif-query` block's `run:` line (#14), read as Motif reads it. Vern runs one shape:
 * `motif query words [--in corpus:<paths>] --where <predicate>`; the paths are workspace-relative files, folders or globs (returned as `paths`); see `predicate` for what compiles. Any other flag (`--in`, `--group`,
 * `--at`, `--select` ...) or verb is a Motif feature vern does not have, so it is refused by name and never ignored:
 * ignoring `--group` would show an answer to a different question. `where` is the predicate text, for display.
 */
export function queryOfRunLine(
  run: string,
): Result<{ query: Query; where: string; paths?: string[] }> {
  const w = words(run);
  if (!w.ok) return w;
  const [motif, verb, from, ...rest] = w.value;
  if (motif !== "motif" || verb !== "query")
    return fail(
      "unsupported_query",
      "vern runs only `motif query words --where <predicate>` run lines",
    );
  if (from !== "words")
    return fail(
      "unsupported_query",
      `vern runs only \`motif query words --where ...\`; ${from ? `\`${from}\`` : "no source"} is not supported`,
    );
  let where: string | undefined;
  let paths: string[] | undefined;
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i] as string;
    const eq = t.startsWith("--where=") ? t.slice("--where=".length) : undefined;
    if (t === "--in" || t.startsWith("--in=")) {
      if (paths) return fail("bad_request", "the run line has two --in");
      const v = t === "--in" ? rest[++i] : t.slice("--in=".length);
      if (v === undefined) return fail("bad_request", "--in has no value");
      if (!v.startsWith("corpus:"))
        return fail("unsupported_query", `vern runs only --in corpus:<paths>, not --in ${v}`);
      paths = v
        .slice("corpus:".length)
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      if (paths.length === 0) return fail("bad_request", "--in corpus: names no path");
    } else if (t === "--where" || eq !== undefined) {
      if (where !== undefined) return fail("bad_request", "the run line has two --where");
      where = eq ?? rest[++i];
      if (where === undefined) return fail("bad_request", "--where has no predicate");
    } else {
      return fail(
        "unsupported_query",
        `vern cannot run ${t.startsWith("-") ? t : `\`${t}\``}: only --in corpus:<paths> and --where are supported`,
      );
    }
  }
  if (where === undefined)
    return fail("unsupported_query", "the run line has no --where: a search needs a morph");
  const query = predicate(where);
  return query.ok
    ? { ok: true, value: { query: query.value, where, ...(paths ? { paths } : {}) } }
    : query;
}
