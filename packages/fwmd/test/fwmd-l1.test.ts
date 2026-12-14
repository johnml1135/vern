// FWMD L1 (language and writing systems), read against the FWMD fixtures vendored in fwmd-fixtures/ (see VENDORED.md) and against the rules their spec sections state. Spec: spec/fwmd.md, "L1. Language and writing systems".
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type Block,
  type DivBlock,
  type FwmdDocument,
  findWritingSystem,
  hasFwmdMarker,
  isFwmdFile,
  isLangTag,
  parse,
  type Run,
  serialize,
} from "../src/index.ts";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fwmd-fixtures");
const input = (name: string) => readFileSync(join(dir, name, "input.md"), "utf8");
const runsOf = (doc: FwmdDocument): Run[] =>
  doc.blocks.flatMap((b: Block) =>
    b.kind === "paragraph" || b.kind === "heading" || b.kind === "quote"
      ? b.runs
      : b.kind === "div"
        ? b.paragraphs.flatMap((p) => p.runs)
        : [],
  );
const codes = (doc: FwmdDocument) =>
  doc.findings.filter((f) => /^(fwmd\.(lang|ws|version)\.|vern\.lang\.)/.test(f.id));

describe("FWMD check fixtures: the same code on the same line", () => {
  const names = readdirSync(dir).filter((n) => existsSync(join(dir, n, "expected-errors.json")));
  it("has the L1 and L2 check fixtures", () => {
    expect(names.filter((n) => n.startsWith("l1-")).length).toBeGreaterThanOrEqual(6);
    expect(names.filter((n) => n.startsWith("l2-")).length).toBeGreaterThanOrEqual(18);
  });
  for (const name of names) {
    it(name, () => {
      const want = JSON.parse(readFileSync(join(dir, name, "expected-errors.json"), "utf8")) as {
        severity: string;
        code: string;
        line: number;
      }[];
      // A list item holds one paragraph in vern, so a gloss fence inside one is read for its findings and then
      // reported as unsupported markup, which FWMD does not (VENDORED.md).
      const inListItem = name === "l2-check-gloss-in-list-item";
      const got = parse(input(name))
        .findings.filter((f) => !f.id.startsWith("vern.")) // Motif's layer, not FWMD's checker
        .filter((f) => !(inListItem && f.id === "fwmd.syntax.unsupported-markup"))
        .map((f) => ({
          severity: f.severity,
          code: f.id,
          line: f.range.start.line + 1,
        }));
      // FWMD reports an unsupported version on line 1, vern on the `fwmd:` line (VENDORED.md).
      const norm = (xs: { severity: string; code: string; line: number }[]) =>
        xs.map((x) => ({
          severity: x.severity,
          code: x.code,
          line: x.code === "fwmd.version.unsupported" ? 0 : x.line,
        }));
      expect(norm(got)).toEqual(norm(want));
    });
  }
  it("the L2 fixtures with no expected errors read with no finding at all", () => {
    const clean = readdirSync(dir).filter(
      (n) => n.startsWith("l2-") && !existsSync(join(dir, n, "expected-errors.json")),
    );
    expect(clean.length).toBeGreaterThanOrEqual(7);
    for (const n of clean) expect(parse(input(n)).findings, n).toEqual([]);
  });
});

describe("spans and divs carry lang (R-L1-1, R-L1-2, R-L1-11)", () => {
  it("l1-span-lang: a span's tag is the run's language, as written", () => {
    const doc = parse(input("l1-span-lang"));
    expect(codes(doc)).toEqual([]);
    expect(
      runsOf(doc)
        .filter((r) => r.ws !== "")
        .map((r) => [r.text, r.ws]),
    ).toEqual([
      ["palit", "seh"],
      ["x", "seh-fonipa-x-etic"],
      ["emphasised", "fr"],
    ]);
  });
  it("l1-div-lang-rtl: a div's lang and dir are on the block and its text is in that language", () => {
    const doc = parse(input("l1-div-lang-rtl"));
    expect(codes(doc)).toEqual([]);
    const div = doc.blocks[0] as DivBlock;
    expect(div).toMatchObject({ kind: "div", lang: "ar", dir: "rtl" });
    expect(div.paragraphs[0]?.runs[0]?.ws).toBe("ar");
    expect(runsOf(doc).find((r) => r.text === "Back to English.")?.ws).toBe("");
  });
  it("l1-explicit-dir-wins: an explicit dir is kept on the run (R-L1-9)", () => {
    const runs = runsOf(parse(input("l1-explicit-dir-wins"))).filter((r) => r.ws !== "");
    expect(runs.map((r) => [r.ws, r.dir])).toEqual([
      ["ar", "ltr"],
      ["en", "rtl"],
    ]);
  });
  it("l1-case-insensitive-tag: tags match the front matter case-insensitively and keep the author's spelling (R-L1-11)", () => {
    const doc = parse(input("l1-case-insensitive-tag"));
    expect(codes(doc)).toEqual([]);
    expect(
      runsOf(doc)
        .map((r) => r.ws)
        .filter(Boolean),
    ).toEqual(["SEH", "ar", "Seh"]);
    expect(findWritingSystem(doc.frontMatter?.writingSystems, "AR")?.font).toBe("Scheherazade New");
  });
  it("l1-v-a-defaults: unmarked text is in no language; .v and .a stand for the front matter's tags (R-L1-3)", () => {
    const doc = parse(input("l1-v-a-defaults"));
    expect(codes(doc)).toEqual([]);
    expect(
      runsOf(doc)
        .map((r) => [r.text, r.ws])
        .filter(([t]) => /palit|buy|vernacular paragraph/.test(t as string)),
    ).toEqual([
      ["palit", "seh"],
      ["buy", "en"],
      ["A whole vernacular paragraph.", "seh"],
    ]);
    expect((doc.blocks.find((b) => b.kind === "div") as DivBlock).lang).toBe("seh");
  });
  it("l1-table-lang: a lang div around a table and spans in its cells read with no language finding", () => {
    expect(codes(parse(input("l1-table-lang")))).toEqual([]);
  });
});

describe("front matter (L1 table)", () => {
  it("reads vernacular, analysis and writing-systems keyed by tag with name, font, keyboard, direction", () => {
    const fm = parse(input("l1-fm-font")).frontMatter;
    expect(fm).toMatchObject({ fwmd: 1, vernacular: "seh", analysis: "en" });
    expect(fm?.writingSystems?.seh).toEqual({
      name: "Sena",
      font: "Charis SIL",
      keyboard: "Sena Keyboard",
      direction: "ltr",
    });
  });
  it("matches keys case-insensitively", () => {
    const doc = parse(
      "---\nFWMD: 1\nVernacular: seh\nWriting-Systems:\n  seh:\n    Font: X\n---\n\n[a]{.v}\n",
    );
    expect(doc.vernacular).toBe("seh");
    expect(runsOf(doc)[0]?.ws).toBe("seh");
  });
  it("R-L1-2: a tag that is not BCP 47 is fwmd.lang.invalid-tag, in the front matter too", () => {
    for (const bad of ["seh_x", "s", "abcd", "seh-", "seh--x"])
      expect(isLangTag(bad), bad).toBe(false);
    for (const ok of ["seh", "x-etic", "zh-Hant-TW", "seh-fonipa-x-etic"])
      expect(isLangTag(ok), ok).toBe(true);
    const doc = parse("---\nfwmd: 1\nvernacular: seh_x\n---\n\nplain\n");
    expect(doc.findings.map((f) => f.id)).toEqual(["fwmd.lang.invalid-tag"]);
  });
  it("R-L1-4: .v without vernacular leaves the element unchanged (the run has no language)", () => {
    const doc = parse(input("l1-check-no-vernacular"));
    expect(runsOf(doc).every((r) => r.ws === "")).toBe(true);
  });
});

describe("old syntax has no alias", () => {
  it("ws= reads as no language, is kept verbatim, and says what to write", () => {
    const doc = parse("---\nfwmd: 1\nvernacular: seh\n---\n\n[x]{ws=seh}\n");
    expect(runsOf(doc)[0]).toMatchObject({ ws: "", extraAttrs: ["ws=seh"] });
    expect(doc.findings.map((f) => f.id)).toEqual(["vern.lang.ws-removed"]);
  });
  it("writingSystems: (camelCase) is an unknown front-matter key: kept, and no writing system is read", () => {
    const doc = parse('---\nfwmd: 1\nwritingSystems:\n  ar:\n    lang: "ar"\n---\n\nx\n');
    expect(doc.frontMatter?.writingSystems).toBeUndefined();
    expect(doc.frontMatter?.extra).toEqual(["writingSystems:", "  ar:", '    lang: "ar"']);
  });
});

describe("what FWMD does not define survives a rewrite byte for byte (owner ruling 2026-12-14)", () => {
  const text = [
    "---",
    "fwmd: 1",
    'vernacular: "seh"',
    "x-review:",
    "  status: draft # keep this comment",
    "  owners: [a, b]",
    "tags: [one, two]",
    "---",
    "",
    "A [span]{lang=seh data-x=1 .mine #anchor} here.",
    "",
    "::: {lang=ar dir=rtl data-note=keep}",
    "",
    "[نص]{.extra}",
    "",
    ":::",
    "",
  ].join("\n");
  const FM = ["---", "fwmd: 1", 'vernacular: "seh"', 'analysis: "en"', "---", ""].join("\n");
  const body = (b: string) => `${FM}\n${b}\n`;
  const cases: [string, string][] = [
    ["an unknown key=value on an unmarked span", "x [a]{zzz=1} y"],
    ["an unknown class on an unmarked span", "x [a]{.extra} y"],
    ["an id on an unmarked span", "x [a]{#id} y"],
    ["ws= in the middle of a line", "x [a]{ws=ar} y"],
    ["ws= at the start of a line", "[a]{ws=ar} x"],
    ["ws= at the end of a line", "x [a]{ws=ar}"],
    ["unknown at the start", "[a]{zzz=1} x"],
    ["unknown at the end", "x [a]{.extra}"],
    ["known then unknown", "[a]{lang=seh} y [a]{zzz=1}"],
    ["mixed known and unknown on one span", "x [a]{lang=seh data-x=1 .mine #anchor} y"],
    ["a vernacular span with an unknown class", "x [a]{.v .mine} y"],
    ["two neighbouring spans with different unknown attributes", "[a]{zzz=1}[b]{zzz=2} c"],
    ["two neighbouring spans with the same unknown attribute", "[a]{zzz=1} [b]{zzz=1}"],
    ["a Motif run attribute beside an unknown one", "x [a]{bold=on zzz=1} y"],
    ["a span inside a list item", "- x [a]{zzz=1}\n- y [b]{.extra}"],
    ["a span in a heading", "## Head [a]{zzz=1}"],
    ["a span inside a lang div", "::: {lang=ar}\n\nx [a]{zzz=1} y\n\n:::"],
    ["a div with unknown attributes", "::: {zzz=1 .extra}\n\nA paragraph.\n\n:::"],
    [
      "a div with a known and an unknown attribute",
      "::: {lang=ar dir=rtl data-note=keep}\n\nx\n\n:::",
    ],
  ];
  for (const [name, b] of cases) {
    it(`${name}: the rewrite is byte for byte`, () => {
      const t = body(b);
      const doc = parse(t);
      expect(doc.findings.filter((f) => f.id.startsWith("fwmd."))).toEqual([]);
      expect(serialize(doc)).toEqual(t);
    });
  }
  it("a span with ws= says what to write, and keeps the block", () => {
    const doc = parse(body("x [a]{ws=ar} y"));
    expect(doc.findings.map((f) => f.id)).toEqual(["vern.lang.ws-removed"]);
  });
  it("unknown front-matter keys, including nested and flow values, come back unchanged", () => {
    const t = `${[
      "---",
      "fwmd: 1",
      'vernacular: "seh"',
      "record: motif-1234",
      "x-review:",
      "  status: draft # keep this comment",
      "  owners: [a, b]",
      "tags: [one, two]",
      "---",
    ].join("\n")}\n\nText.\n`;
    const doc = parse(t);
    expect(doc.findings).toEqual([]);
    expect(serialize(doc)).toEqual(t);
  });
  it("a whole document with unknown attributes everywhere round-trips and rewriting it twice changes nothing", () => {
    const out = serialize(parse(text));
    expect(out).toEqual(text);
    expect(serialize(parse(out))).toEqual(out);
  });
  it("is silent about them when rendering: the language is still read", () => {
    const runs = runsOf(parse(text));
    expect(runs.find((r) => r.text === "span")?.ws).toBe("seh");
  });
});

describe("a malformed attribute block stays literal text, with no finding (R-L1-14)", () => {
  const FM = "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n";
  for (const b of [
    "[d]{lang=q q}",
    "[e]{x=}",
    "[e]{lang=seh x=}",
    "[f]{.v lang}",
    "[h]{lang=seh bold}",
  ]) {
    it(b, () => {
      const doc = parse(`${FM}${b}\n`);
      expect(doc.findings).toEqual([]);
      expect(
        runsOf(doc)
          .map((r) => r.text)
          .join(""),
      ).toBe(b);
      expect(runsOf(doc).every((r) => r.ws === "" && !r.extraAttrs)).toBe(true);
    });
  }
  it("l1-malformed-attributes: the fixture's four examples are literal and unreported", () => {
    const doc = parse(input("l1-malformed-attributes"));
    expect(doc.findings).toEqual([]);
    expect(runsOf(doc).every((r) => r.ws === "")).toBe(true);
  });
});

describe("the writer writes the FWMD forms", () => {
  it("writes .v, .a, lang= and dir=, and a lang div with a blank line inside its fences (R-L0-2, R-L1-3)", () => {
    const src =
      "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n[a]{.v} [b]{.a} [c]{lang=fr dir=ltr}\n\n::: {lang=ar dir=rtl}\n\nنص\n\n:::\n";
    const out = serialize(parse(src));
    expect(out.slice(out.indexOf("\n\n") + 2)).toBe(
      "[a]{.v} [b]{.a} [c]{lang=fr dir=ltr}\n\n::: {lang=ar dir=rtl}\n\nنص\n\n:::\n",
    );
  });
  it("rewrites an old-profile run as plain text only when it carries no tag; never writes ws=", () => {
    const out = serialize(parse("[x]{lang=ar}\n"), { writeFrontMatter: false });
    expect(out).toBe("[x]{lang=ar}\n");
    expect(out).not.toContain("ws=");
  });
});

describe("what is an FWMD file (owner ruling 2026-12-14)", () => {
  const fm = "---\nfwmd: 1\nvernacular: seh\n---\n\nText\n";
  it("`.fw.md` is FWMD by its name, and a plain `.md` file by `fwmd: 1` in its front matter", () => {
    expect(isFwmdFile("/g/intro.fw.md")).toBe(true);
    expect(isFwmdFile("/g/INTRO.FW.MD")).toBe(true);
    expect(isFwmdFile("/g/notes.md", fm)).toBe(true);
    expect(isFwmdFile("/g/notes.markdown", fm)).toBe(true);
    expect(isFwmdFile("/g/notes.md", `﻿${fm.replace(/\n/g, "\r\n")}`)).toBe(true);
  });
  it("a plain .md file with no marker, another version, or the marker in the body is not FWMD", () => {
    expect(isFwmdFile("/g/notes.md", "# Notes\n")).toBe(false);
    expect(isFwmdFile("/g/notes.md")).toBe(false);
    expect(isFwmdFile("/g/notes.md", "---\nfwmd: 2\n---\n")).toBe(false);
    expect(isFwmdFile("/g/notes.md", "---\ntitle: x\n---\n\nfwmd: 1\n")).toBe(false);
    expect(isFwmdFile("/g/guide.fwmd", fm)).toBe(false);
    expect(hasFwmdMarker("---\nfwmd: 1")).toBe(false);
  });
});

describe("a real-sized Guide in the FWMD syntax (the generated 1,650 lines)", () => {
  const guides = join(dirname(fileURLToPath(import.meta.url)), "guides");
  const big = (): string => {
    const parts = ["phonology.fw.md", "mixed-scripts.fw.md", "frame.fw.md"].map((f) =>
      readFileSync(join(guides, f), "utf8"),
    );
    const out: string[] = [];
    let lines = 0;
    for (let i = 0; lines < 1650; i++) {
      const part = parts[i % parts.length] ?? "";
      // One front matter at the top: the other copies keep only their bodies.
      const body = i === 0 ? part : part.replace(/^---\n[\s\S]*?\n---\n/, "");
      out.push(body);
      lines += body.split("\n").length;
    }
    return out.join("\n");
  };
  it("reads with no error, keeps every tagged run, and writes back what it read", () => {
    const text = big();
    expect(text.split("\n").length).toBeGreaterThanOrEqual(1650);
    expect(text).not.toMatch(/\bws=/);
    const t0 = performance.now();
    const doc = parse(text, { tableStyles: { header: "GDR Table Header", row: "GDR Table Row" } });
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(doc.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(runsOf(doc).some((r) => r.ws === "ar")).toBe(true);
    expect(runsOf(doc).some((r) => r.ws === "qaa" && r.via === "v")).toBe(true);
  });
});

describe("a Motif attribute with a value Motif does not read", () => {
  const text = "---\nfwmd: 1\n---\n\nA [x]{bold=yes} b.\n";
  it("is reported as vern.attribute.malformed, never under fwmd.*, and the attribute is kept", () => {
    const doc = parse(text);
    const ids = doc.findings.map((f) => f.id);
    expect(ids).toEqual(["vern.attribute.malformed"]);
    expect(ids.some((i) => i.startsWith("fwmd."))).toBe(false);
    expect(serialize(doc)).toBe(text);
    // Written from the model too (canonical), the attribute is still there.
    expect(serialize(doc, { canonical: true })).toContain("bold=yes");
  });
});
