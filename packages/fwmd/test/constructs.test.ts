import { describe, expect, it } from "vitest";
import {
  type Block,
  canonicalize,
  parse,
  parseExpect,
  parseFenceBody,
  serialize,
  validate,
  writeFence,
} from "../src/index.ts";

const FM = '---\nfwmd: 1\nanalysis: "en"\nvernacular: "ceb"\n---\n\n';
const body = (md: string, options = {}) => parse(FM + md, options);
const first = (md: string, options = {}): Block => {
  const b = body(md, options).blocks[0];
  if (!b) throw new Error("no block");
  return b;
};
const runsOf = (b: Block) => (b.kind === "paragraph" ? b.runs : []);

describe("front matter", () => {
  it("reads the defaults and the writing systems", () => {
    const doc = parse(
      '---\nfwmd: 1\nanalysis: "en"\nvernacular: "ceb"\nwriting-systems:\n  ar:\n    font: "Scheherazade New"\n    direction: rtl\n---\n\nx\n',
    );
    expect(doc.analysis).toBe("en");
    expect(doc.vernacular).toBe("ceb");
    expect(doc.frontMatter?.writingSystems?.ar).toEqual({
      direction: "rtl",
      font: "Scheherazade New",
    });
  });
  it("refuses a newer version with an LSP-shaped range", () => {
    const [f] = validate("---\nfwmd: 9\n---\n\nx\n");
    expect(f?.id).toBe("fwmd.version.unsupported");
    expect(f?.range).toEqual({ start: { line: 1, character: 0 }, end: { line: 1, character: 7 } });
    expect(f?.severity).toBe("error");
  });
  it("takes the host's defaults when the file has no front matter", () => {
    const doc = parse("[x]{.v}\n", { analysis: "en", vernacular: "ceb" });
    expect(runsOf(doc.blocks[0] as Block)[0]?.ws).toBe("ceb");
  });
  it("ignores a byte order mark and CRLF", () => {
    const doc = parse(`﻿${FM.replace(/\n/g, "\r\n")}one\r\ntwo\r\n`);
    expect(runsOf(doc.blocks[0] as Block)[0]?.text).toBe("one two");
  });
});

describe("runs and writing systems", () => {
  it("resolves ws per run: no language when unmarked, .v and .a for the declared tags, lang= for any other (FWMD R-L1-3)", () => {
    const runs = runsOf(first("a [b]{.v} [c]{lang=ar} [d]{.a}\n"));
    expect(runs.map((r) => [r.text, r.ws])).toEqual([
      ["a ", ""],
      ["b", "ceb"],
      [" ", ""],
      ["c", "ar"],
      [" ", ""],
      ["d", "en"],
    ]);
  });
  it("reads bold and italic marks as properties", () => {
    const runs = runsOf(first("a **b** *c*\n"));
    expect(runs.map((r) => r.props ?? {})).toEqual([{}, { bold: "on" }, {}, { italic: "on" }]);
  });
  it("reads superscript and subscript", () => {
    const runs = runsOf(first("x^2^ H~2~O\n"));
    expect(runs.find((r) => r.text === "2")?.props).toEqual({ superscript: "super" });
  });
  it("normalises text to NFD", () => {
    const runs = runsOf(first("café\n"));
    expect(runs[0]?.text).toBe("café");
  });
  it("keeps the written form with normalize: false", () => {
    const nfc = "caf\u00e9";
    expect(runsOf(first(`${nfc}\n`))[0]?.text).toBe(nfc.normalize("NFD"));
    expect(runsOf(first(`${nfc}\n`, { normalize: false }))[0]?.text).toBe(nfc);
  });
});

describe("blocks", () => {
  it("reads headings, lists, quotes and divs", () => {
    const doc = body(
      "# H\n\n- a\n- b\n\n1. c\n\n> q\n\n::: {custom-style=Example spaceBefore=6000}\nx\n:::\n",
    );
    expect(doc.blocks.map((b) => b.kind)).toEqual(["heading", "list", "list", "quote", "div"]);
    const div = doc.blocks[4];
    expect(div?.kind === "div" && div.style).toBe("Example");
    expect(div?.kind === "div" && div.props).toEqual({ spaceBefore: "6000" });
  });
  it("reports a heading deeper than three", () => {
    expect(validate(`${FM}#### x\n`)[0]?.id).toBe("fwmd.heading.too-deep");
  });
  it("reports markup it has no counterpart for", () => {
    expect(validate(`${FM}<b>x</b>\n`)[0]?.id).toBe("fwmd.syntax.unsupported-markup");
  });
});

describe("pipe tables", () => {
  const tableStyles = { header: "GDR Table Header", row: "GDR Table Row" };
  it("reads header, rows and cell runs", () => {
    const b = first("| Form | Gloss |\n|---|---|\n| [palit]{.v} | change |\n", { tableStyles });
    expect(b.kind).toBe("table");
    if (b.kind !== "table") return;
    expect(b.header).toHaveLength(2);
    expect(b.rows[0]?.[0]?.[0]).toMatchObject({ text: "palit", ws: "ceb" });
  });
  it("reports a ragged row", () => {
    const ids = validate(`${FM}| A | B |\n|---|---|\n| 1 |\n`, { tableStyles }).map((f) => f.id);
    expect(ids).toContain("fwmd.table.ragged");
  });
  it("writes a table back as a pipe table with escaped pipes", () => {
    const md = "| A |\n|---|\n| a\\|b |\n";
    expect(canonicalize(FM + md, { tableStyles, writeFrontMatter: false })).toBe(md);
  });
});

describe("links", () => {
  const project = {
    analysis: "en",
    vernacular: "ceb",
    writingSystems: {
      en: { lang: "en", dir: "ltr" as const, font: "" },
      ceb: { lang: "ceb", dir: "ltr" as const, font: "" },
    },
    objects: [
      {
        guid: "7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
        path: "/lexicon/palit(2)",
        tool: "lexiconEdit",
        name: "palit",
      },
    ],
  };
  it("binds a path to its GUID and writes the name form", () => {
    const out = canonicalize(`${FM}[palit](/lexicon/palit(2))\n`, {
      project,
      writeFrontMatter: false,
    });
    expect(out).toBe(
      "[palit](/lexicon/palit(2)){.name guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d}\n",
    );
  });
  it("writes the five forms", () => {
    const md = `${FM}[palit](/lexicon/palit(2)){guid=7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d}\n`;
    const e = canonicalize(md, { project, linkForm: "E", writeFrontMatter: false });
    expect(e).toBe("[palit](/objects/7d2c9a10-3e4f-4a5b-8c6d-7e8f9a0b1c2d){.name}\n");
    const c = canonicalize(md, { project, linkForm: "C", writeFrontMatter: false });
    expect(c).toContain("silfw://localhost/link?database%3dthis%24%26tool%3dlexiconEdit");
    const d = canonicalize(md, {
      project,
      linkForm: "D",
      projectName: "Sena3",
      writeFrontMatter: false,
    });
    expect(d).toContain("motif://projects/Sena3/lexicon/palit(2)?guid=");
  });
  it("flags a link to a GUID the project does not know", () => {
    const f = validate(`${FM}[x](/lexicon/palit(2)){guid=aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa}\n`, {
      project,
    });
    expect(f.map((x) => [x.id, x.severity])).toEqual([["fwmd.link.broken", "warning"]]);
  });
  it("keeps an external link as object data", () => {
    const r = runsOf(first("[site](https://example.org/)\n"))[0];
    expect(r?.objData).toBe("\u0004https://example.org/");
  });
});

describe("findings", () => {
  it("are zero-based, UTF-16, end exclusive, in source order", () => {
    const f = validate(`${FM}ok\n\n[x]{bold=maybe}\n`);
    expect(f).toHaveLength(1);
    expect(f[0]?.range.start.line).toBe(8);
    expect(f[0]?.range.end.line).toBe(8);
    expect(f[0]?.range.end.character).toBeGreaterThan(f[0]?.range.start.character ?? 0);
  });
  it("answers ws= with a vern-layer warning and keeps the attribute, no alias (FWMD L1)", () => {
    const doc = parse(`${FM}[x]{ws=ceb}\n`);
    expect(doc.findings.map((f) => [f.id, f.severity])).toEqual([
      ["vern.lang.ws-removed", "warning"],
    ]);
    expect(runsOf(doc.blocks[0] as Block)[0]).toMatchObject({ ws: "", extraAttrs: ["ws=ceb"] });
  });
});

describe("writer", () => {
  const w = (md: string) => canonicalize(FM + md, { writeFrontMatter: false });
  it("writes attributes in canonical order", () => {
    expect(w("[x]{italic=on bold=off lang=ar}\n")).toBe("[x]{lang=ar bold=off italic=on}\n");
  });
  it("uses stars only where the star rule allows", () => {
    expect(w("[a]{bold=on} [ b]{bold=on}\n")).toBe("**a** [&#x20;b]{bold=on}\n");
  });
  it("escapes only where Pandoc would read markup", () => {
    expect(w("a\\*b 1 < 2 x@y\n")).toBe("a\\*b 1 < 2 x@y\n");
    expect(w("\\# not a heading\n")).toBe("\\# not a heading\n");
  });
  it("writes the front matter with the declared tags first (FWMD L1)", () => {
    const fm =
      '---\nfwmd: 1\nvernacular: "ceb"\nanalysis: "en"\nwriting-systems:\n  ar:\n    font: "Scheherazade New"\n    direction: rtl\n---\n\n';
    const out = serialize(parse(`${fm}[x]{lang=ar}\n`));
    expect(
      out.startsWith('---\nfwmd: 1\nvernacular: "ceb"\nanalysis: "en"\nwriting-systems:\n  ar:\n'),
    ).toBe(true);
    expect(out).toContain('    font: "Scheherazade New"\n    direction: rtl');
  });
  it("writes an empty paragraph as a marker", () => {
    expect(w("[]{.v .empty}\n")).toBe("[]{.v .empty}\n");
  });
  it("numbers lists from 1", () => {
    expect(w("3. a\n4. b\n")).toBe("1. a\n2. b\n");
  });
});

describe("Guide fences", () => {
  it("reads motif-query, motif-claim and motif-show as ordered key:value entries", () => {
    const doc = body(
      "```motif-query\nid: q1\nrun: motif query forms --group letters\nexpect: none\nexpect: 100..150 where kind=alternate\n```\n\n```motif-show\nquery: q1\nshow: table\n```\n",
    );
    const [q, s] = doc.blocks;
    expect(q?.kind === "fence" && q.entries.map((e) => e.key)).toEqual([
      "id",
      "run",
      "expect",
      "expect",
    ]);
    expect(s?.kind === "fence" && s.fence).toBe("motif-show");
  });
  it("keeps unknown lines and writes the fence back exactly", () => {
    const text = "```motif-claim\nid: c1\nsays: x\nnot a record line\n```";
    const block = parseFenceBody("motif-claim", "id: c1\nsays: x\nnot a record line");
    expect(writeFence(block)).toBe(text);
  });
  it("splits an expectation from its predicate", () => {
    expect(parseExpect("100..150 where kind=alternate")).toEqual({
      raw: "100..150",
      predicate: "kind=alternate",
    });
    expect(parseExpect("none")).toEqual({ raw: "none" });
  });
});

describe("interlinear div", () => {
  it("reads labelled lines and writes them back", () => {
    const md =
      "::: {.interlinear}\nword: [a b]{.v}\nmorphemes: [a b]{.v}\ngloss: X Y\ntranslation: t\n:::\n";
    const b = first(md);
    expect(b.kind).toBe("interlinear");
    expect(canonicalize(FM + md, { writeFrontMatter: false })).toBe(md);
  });
});

describe("dollar signs", () => {
  it("one in each of two bullets is not a math span", () => {
    const md = "- grep '(a|b)$' here\n- grep '(c|d)$' there\n";
    expect(validate(FM + md).filter((f) => f.severity === "error")).toEqual([]);
  });
  it("two in one paragraph still are", () => {
    expect(validate(`${FM}cost $a and b$ here\n`).map((f) => f.id)).toContain(
      "fwmd.syntax.unsupported-markup",
    );
  });
});

describe("parseSilfwQuery", () => {
  it("reads a stored silfw URL, drops this$ and survives bad percent-escapes", async () => {
    const { parseSilfwQuery } = await import("../src/links.ts");
    expect(
      parseSilfwQuery(
        "silfw://localhost/link?database%3dthis%24%26tool%3dlexiconEdit%26guid%3dg1%26tag%3dt",
      ),
    ).toEqual({
      tool: "lexiconEdit",
      guid: "g1",
      tag: "t",
    });
    expect(parseSilfwQuery("silfw://localhost/link?guid=100%")).toEqual({ guid: "100%" });
    // Decoded once for the query and once per value.
    expect(parseSilfwQuery("silfw://localhost/link?guid%3Dab%2525cd%26tool%3Dt")).toEqual({
      guid: "ab%cd",
      tool: "t",
    });
  });
});
