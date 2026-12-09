import { describe, expect, it } from "vitest";
import { queryOfRunLine } from "../src/index.ts";

const where = (run: string) => {
  const r = queryOfRunLine(run);
  return r.ok ? r.value.query.where : r;
};

describe("queryOfRunLine (#14): Motif's --where predicate", () => {
  it("compiles morph(item), quoted or bare, to a query v2 morph", () => {
    expect(where("motif query words --where 'morph(PST)'")).toEqual({ morph: "PST" });
    expect(where('motif query words --where "morph(entry:E1)"')).toEqual({ morph: "entry:E1" });
    expect(where("motif query words --where='morph(\"root.class:Transitive Verb\")'")).toEqual({
      morph: "root.class:Transitive Verb",
    });
  });

  it("reads Motif's quoted items with \\\" and \\\\ escapes, and keeps a quoted or inside the item", () => {
    expect(where('motif query words --where \'morph("a\\"b")\'')).toEqual({ morph: 'a"b' });
    expect(where("motif query words --where 'morph(\"a\\\\b\")'")).toEqual({ morph: "a\\b" });
    expect(where("motif query words --where 'morph(\"a or b\")'")).toEqual({ morph: "a or b" });
  });

  it("takes --in corpus:<paths> as workspace paths; none means the whole workspace", () => {
    const r = queryOfRunLine(
      "motif query words --in corpus:texts/a.md,docs/**/*.txt --where 'morph(PST)'",
    );
    expect(r.ok && r.value.paths).toEqual(["texts/a.md", "docs/**/*.txt"]);
    const all = queryOfRunLine("motif query words --where 'morph(PST)'");
    expect(all.ok && all.value.paths).toBeUndefined();
  });

  it("compiles morphs joined by or, keeping the text for display", () => {
    const r = queryOfRunLine("motif query words --where 'morph(PST) or morph(entry:a)'");
    expect(r).toMatchObject({
      ok: true,
      value: {
        where: "morph(PST) or morph(entry:a)",
        query: {
          version: "motif.query.v2",
          from: "wordforms",
          where: { or: [{ morph: "PST" }, { morph: "entry:a" }] },
        },
      },
    });
  });

  it.each([
    [
      "motif query words --where 'seq(root:kib, CAUS)'",
      "--where seq(...) is not supported in Vern",
    ],
    ["motif query words --where 'form ~ \".*ing$\"'", "--where form ... is not supported in Vern"],
    [
      "motif query words --where kind=alternate",
      "--where kind=alternate ... is not supported in Vern",
    ],
    ["motif query words --where 'morph(PST) and morph(CAUS)'", "is not supported in Vern"],
    ["motif query words --where PST", "is not supported in Vern"],
    ['motif query words --where \'{"version":"motif.query.v2"}\'', "is not supported in Vern"],
  ])("refuses the predicate in %j by name", (run, why) => {
    const r = queryOfRunLine(run);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe("unsupported_query");
    expect(!r.ok && r.error.message).toContain(why);
  });

  it.each([
    ["motif query words --where 'morph(PST)' --group parse.state", /--group/],
    ["motif query words --in file:words.tsv --where 'morph(PST)'", /--in file:words.tsv/],
    ["motif query words --in corpus: --where 'morph(PST)'", /names no path/],
    ["motif query words --in corpus:a --in corpus:b --where 'morph(PST)'", /two --in/],
    ["motif query words --where 'morph(PST)' --at baseline", /--at/],
    ["motif query forms --where 'morph(PST)'", /`forms`/],
    ["motif query words 'morph(PST)'", /`morph\(PST\)`/],
    ["motif query words", /no --where/],
    ["motif query words --where", /no predicate/],
    ["motif query words --where 'morph(a)' --where 'morph(b)'", /two --where/],
    ["motif group --where a", /only `motif query/],
    ["motif query", /no source/],
    ["motif query words --where 'morph(a)", /unclosed quote/],
    ["motif query words --where 'morph()'", /morph\(\) needs an item/],
    ["motif query words --where 'morph(a b)'", /takes one item/],
    ["motif query words --where 'morph(a,b)'", /takes one item/],
    ["motif query words --where 'morph(a) OR morph(b)'", /takes one item|not supported/],
    ["motif query words --where 'morph (a)'", /not supported in Vern/],
    ["", /only `motif query/],
    [`motif query words --where "morph('x')"`, /Quote values with double quotes: "x"/],
  ])("refuses %j by name, never ignoring part of it", (run, why) => {
    const r = queryOfRunLine(run);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.message).toMatch(why);
  });
});
