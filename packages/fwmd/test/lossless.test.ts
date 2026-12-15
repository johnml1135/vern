// The rewrite is lossless by construction: what the reader saw and nobody edited comes back byte for byte.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type FwmdDocument, parse, type Run, serialize } from "../src/index.ts";
import { itemsOf } from "../src/items.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".git" || name === ".vscode-test")
      continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(fw\.md|fwmd|md)$/i.test(name)) out.push(p);
  }
  return out;
}

const roundTrip = (text: string) => serialize(parse(text));

describe("serialize(parse(x)) is x", () => {
  const files = walk(join(repo, "packages")).concat(walk(join(repo, "docs")));
  it("has files to run over", () => expect(files.length).toBeGreaterThan(20));
  for (const f of files) {
    it(f.slice(repo.length + 1), () => {
      const text = readFileSync(f, "utf8");
      expect(roundTrip(text)).toBe(text);
    });
  }

  it("the vendored FWMD fixtures (every input.md)", () => {
    const dir = join(here, "fwmd-fixtures");
    const names = readdirSync(dir).filter((n) => existsSync(join(dir, n, "input.md")));
    expect(names.length).toBeGreaterThanOrEqual(40);
    for (const n of names) {
      const text = readFileSync(join(dir, n, "input.md"), "utf8");
      expect(roundTrip(text), n).toBe(text);
    }
  });

  it("every case of Motif's conformance fixtures, whole as a file", () => {
    const dir = join(here, "conformance");
    let n = 0;
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      const cases = JSON.parse(readFileSync(join(dir, f), "utf8")) as { markdown?: string }[];
      for (const c of Array.isArray(cases) ? cases : []) {
        if (typeof c.markdown !== "string") continue;
        n++;
        expect(roundTrip(c.markdown), `${f}: ${c.markdown.slice(0, 40)}`).toBe(c.markdown);
        const whole = `---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n${c.markdown}\n`;
        expect(roundTrip(whole), `${f} (with front matter): ${c.markdown.slice(0, 40)}`).toBe(
          whole,
        );
      }
    }
    expect(n).toBeGreaterThan(100);
  });

  it("the generated 1,650-line Guide", () => {
    const guides = join(here, "guides");
    const parts = ["phonology.fw.md", "mixed-scripts.fw.md", "frame.fw.md"].map((f) =>
      readFileSync(join(guides, f), "utf8"),
    );
    const out: string[] = [];
    let lines = 0;
    for (let i = 0; lines < 1650; i++) {
      const part = parts[i % parts.length] ?? "";
      const body = i === 0 ? part : part.replace(/^---\n[\s\S]*?\n---\n/, "");
      out.push(body);
      lines += body.split("\n").length;
    }
    const text = out.join("\n");
    expect(roundTrip(text)).toBe(text);
  });

  it("line ends and a byte order mark come back", () => {
    for (const t of [
      "---\r\nfwmd: 1\r\n---\r\n\r\nA [a]{zzz=1} b.\r\n",
      "﻿---\nfwmd: 1\n---\n\nText\n",
      "no front matter\n\nTwo paragraphs\n",
      "",
      "\n\n\n",
      "---\nfwmd: 99\n---\n\nbody\n",
      "  leading   spaces\n\n\n\nand   gaps  \n\n\n",
    ]) {
      expect(roundTrip(t)).toBe(t);
    }
  });
});

/** The reader merges neighbours that say the same thing and an edited model has not been through it; `via` is only how the language was spelled. */
function normRuns(runs: Run[]) {
  const merged: Record<string, unknown>[] = [];
  for (const run of runs) {
    const { via: _via, ...rest } = run;
    const last = merged.at(-1);
    const plain = (x: Record<string, unknown>) => JSON.stringify({ ...x, text: "" });
    if (
      last &&
      !run.link &&
      run.picture === undefined &&
      !run.newPicture &&
      plain(last) === plain(rest)
    )
      last.text = `${last.text}${run.text}`;
    else merged.push({ ...rest });
  }
  return merged;
}

// A small, seeded generator of the shapes that broke the model-based writer.
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}
const ATTRS_ALL = [
  "zzz=1",
  ".extra",
  "#id",
  "ws=ar",
  "lang=seh",
  "lang=ar dir=rtl",
  "lang=q q",
  "x=",
  ".v",
  ".a",
  ".v lang",
  "lang=seh bold",
  "dir=bad",
  "dir=rtl",
  'q="a b"',
  "q=1 q=2",
  "bold=on",
  "custom-style=Emph",
  "lang=seh zzz=1 .mine #anchor",
  "p6=1",
  "lang=SEH",
  "lang=",
  "}",
  "{",
  "lang=seh}",
  "",
];
const WORDS_ALL = [
  "a",
  "word",
  "[a]",
  "x y",
  "**b**",
  "*i*",
  "kitabu",
  "كتاب",
  "1234",
  "a_b",
  "[",
  "]",
  "\\",
];
/** What the generators draw from; the edit-then-compare property swaps in well-formed lists. */
let ATTRS: string[] = ATTRS_ALL;
let WORDS: string[] = WORDS_ALL;
let LINKS: string[] = [];
let GAPS: string[] = ["\n\n", "\n\n", "\n\n\n", "\n"];
function span(r: () => number, depth = 0): string {
  const w = WORDS[Math.floor(r() * WORDS.length)] as string;
  const inner = depth < 2 && r() < 0.25 ? `${w} ${span(r, depth + 1)}` : w;
  const a = ATTRS[Math.floor(r() * ATTRS.length)] as string;
  return `[${inner}]{${a}}`;
}
function line(r: () => number): string {
  if (LINKS.length === 0) LINKS = LINKS_ALL;
  const n = 1 + Math.floor(r() * 4);
  return Array.from({ length: n }, () =>
    r() < 0.12
      ? (LINKS[Math.floor(r() * LINKS.length)] as string)
      : r() < 0.55
        ? span(r)
        : (WORDS[Math.floor(r() * WORDS.length)] as string),
  ).join(r() < 0.3 ? "" : " ");
}
const LINKS_ALL = [
  "[a link](#some-id)",
  "[(2)](#g1)",
  "[(2b)](#g2)",
  "[Section](/objects/6e4f5c10-1b2a-4c3d-8e9f-0a1b2c3d4e5f){.name}",
  "[x](https://example.org/a_b?c=1)",
  "[a [b]{lang=seh}](#id)",
  "[w](/lexicon/palit(2))",
  "![pic](/files/a.png)",
  "[ref]",
];
const GLOSS_LINES = [
  "\\tx-seh  a b",
  "\\mb-seh  a- b",
  "\\ge-en   X- Y",
  "\\ps-en   N V",
  "\\ft-en   'x'",
  "\\lt   z",
  "\\nt-en  n",
  "\\xx-en  unknown",
  "not a marker",
  "",
  "\\tx-seh_x  q",
  "\\tx",
  "\\ft-EN  Q",
  "  \\tx-seh  indented",
  "\\tx-seh\ttab",
  "\\ft-en   trailing  ",
];
const OPENS = [
  "```{.gloss}",
  "```{.gloss #g1}",
  "~~~{.gloss #g2}",
  "````{.gloss}",
  "```{.gloss .extra #g3 zzz=1}",
  "``` {.gloss}",
  "```gloss",
  "```{.gloss",
  "```{.gloss #g1}",
];
function gloss(r: () => number): string {
  const open = OPENS[Math.floor(r() * OPENS.length)] as string;
  const fence = /^(`+|~+)/.exec(open)?.[1] ?? "```";
  const n = Math.floor(r() * 6);
  const body = Array.from({ length: n }, () => GLOSS_LINES[Math.floor(r() * GLOSS_LINES.length)]);
  return `${[open, ...body, ...(r() < 0.9 ? [fence] : [])].join("\n")}`;
}
function fenceBlock(r: () => number): string {
  const k = r();
  const g = gloss(r);
  if (k < 0.3) return g;
  if (k < 0.45)
    return `::: {.example #ex${Math.floor(r() * 3)}}\n\n${g}\n\n${line(r)}\n\n${gloss(r)}\n\n:::`;
  if (k < 0.55) return `::: {.example}\n\n${line(r)}\n\n:::`;
  if (k < 0.7)
    return g
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n");
  if (k < 0.8)
    return `- item\n\n${g
      .split("\n")
      .map((l) => `  ${l}`)
      .join("\n")}`;
  if (k < 0.9) return `::: {.interlinear}\nword: a b\nmorphemes: a b\ngloss: X Y\n:::`;
  return `\`\`\`motif-query\nid: q\nrun: x\n\`\`\``;
}
function block(r: () => number): string {
  if (r() < 0.2) return fenceBlock(r);
  const k = r();
  if (k < 0.35) return line(r);
  if (k < 0.5)
    return `${"#".repeat(1 + Math.floor(r() * 3))} ${line(r)}${r() < 0.4 ? ` {${ATTRS[Math.floor(r() * ATTRS.length)]}}` : ""}`;
  if (k < 0.7) {
    const head = `{${ATTRS[Math.floor(r() * ATTRS.length)]}}`;
    const gap = r() < 0.5 ? "\n" : "";
    return `::: ${head}\n${gap}${line(r)}\n${gap}:::`;
  }
  if (k < 0.8) return `- ${line(r)}\n- ${line(r)}`;
  if (k < 0.9) return `> ${line(r)}`;
  return `| ${line(r)} | ${line(r)} |\n|---|---|\n| ${line(r)} | b |`;
}
function document(r: () => number): string {
  const fm = [
    "",
    "---\nfwmd: 1\n---\n\n",
    '---\nfwmd: 1\nvernacular: "seh"\nanalysis: "en"\nrecord: m-1\nx:\n  y: [1, 2]\n---\n\n',
    "---\nfwmd: 1\nvernacular: seh\nwriting-systems:\n  ar:\n    direction: rtl\n---\n\n",
  ][Math.floor(r() * 4)] as string;
  const n = 1 + Math.floor(r() * 6);
  const gaps = GAPS;
  let body = "";
  for (let i = 0; i < n; i++)
    body += (i ? (gaps[Math.floor(r() * gaps.length)] as string) : "") + block(r);
  return `${fm}${body}${r() < 0.8 ? "\n" : ""}`;
}

describe("a generated corpus of attribute and span shapes", () => {
  it("2,000 files: serialize(parse(x)) is x", { timeout: 60_000 }, () => {
    const r = rng(20261214);
    const bad: string[] = [];
    for (let i = 0; i < 2000; i++) {
      const t = document(r);
      let out: string;
      try {
        out = roundTrip(t);
      } catch (e) {
        bad.push(`threw ${String(e)} on ${JSON.stringify(t)}`);
        continue;
      }
      if (out !== t) bad.push(`${JSON.stringify(t)} -> ${JSON.stringify(out)}`);
      if (bad.length > 5) break;
    }
    expect(bad).toEqual([]);
  });
});

describe("an edited block keeps the runs nobody touched (#325)", () => {
  const fm = "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n";
  const runsOf = (doc: FwmdDocument, i = 0) => {
    const b = doc.blocks[i];
    if (!b || !("runs" in b)) throw new Error("not a block with runs");
    return b.runs;
  };
  it("a block nobody edited keeps nested spans, a gap and a space entity, and an edited neighbour does not touch it", () => {
    const keep = "Keep [a [b]{bold}]{lang=seh} and [c]{lang=seh}[d]{lang=seh} here.";
    const text = `${fm}${keep}\n\nSecond.\n`;
    const doc = parse(text);
    const second = doc.blocks[1];
    if (second && "runs" in second) second.runs = [{ text: "Changed", ws: "" }];
    expect(serialize(doc)).toBe(text.replace("Second.", "Changed"));
  });
  it("adjacent spans of an edited block stay as the author wrote them", () => {
    const text = `${fm}Edit [c]{lang=seh}[d]{lang=seh} me.\n`;
    const doc = parse(text);
    doc.blocks[0] && "runs" in doc.blocks[0] && doc.blocks[0].runs.push({ text: " More.", ws: "" });
    expect(serialize(doc)).toBe(`${fm}Edit [c]{lang=seh}[d]{lang=seh} me. More.\n`);
  });
  it("editing one nested run rewrites only the construct it is in", () => {
    const text = `${fm}Before [a [b]{bold}]{lang=seh} and [c]{lang=seh}[d]{lang=seh} after **kept** end.\n`;
    const doc = parse(text);
    const runs = runsOf(doc);
    const k = runs.findIndex((r) => r.text === "cd");
    expect(k).toBeGreaterThan(0);
    (runs[k] as { text: string }).text = "cdX";
    const out = serialize(doc);
    expect(out.startsWith(`${fm}Before [a [b]{bold}]{lang=seh} and `)).toBe(true);
    expect(out.endsWith(" after **kept** end.\n")).toBe(true);
    expect(out).toContain("[cdX]{lang=seh}");
  });
  it("editing a link's text keeps the links around it, a heading, a quote, a list item and a div paragraph", () => {
    const link = "[Section](/objects/6e4f5c10-1b2a-4c3d-8e9f-0a1b2c3d4e5f){.name}";
    const body = [
      `## Title [t]{zzz=1} ${link} tail`,
      `> Quote [q [r]{lang=seh}]{.extra} ${link} end`,
      `- Item [i]{lang=seh} ${link} last`,
      `::: {lang=seh}\n\nDiv [d]{.v} ${link} fin\n\n:::`,
    ];
    const text = `${fm}${body.join("\n\n")}\n`;
    for (let n = 0; n < body.length; n++) {
      const doc = parse(text);
      const b = doc.blocks[n];
      const first =
        b?.kind === "list"
          ? b.items[0]
          : b?.kind === "div"
            ? b.paragraphs[0]
            : (b as { runs: unknown[] });
      const runs = (first as { runs: { text: string }[] }).runs;
      const k = runs.findIndex((r) => /^(Title|Quote|Item|Div)/.test(r.text));
      expect(k, `block ${n}`).toBe(0);
      (runs[k] as { text: string }).text = (runs[k]?.text ?? "").replace(/^\w+/, "$&Z");
      const out = serialize(doc);
      const want = body.map((x, m) => (m === n ? x.replace(/(Title|Quote|Item|Div) /, "$1Z ") : x));
      expect(out).toBe(`${fm}${want.join("\n\n")}\n`);
    }
  });
  it("a run kept in an edited block is not written again with the options of this call", () => {
    const text = `${fm}Keep [a]{lang=seh} and edit.\n`;
    const doc = parse(text);
    doc.blocks[0] && "runs" in doc.blocks[0] && doc.blocks[0].runs.push({ text: " More", ws: "" });
    const out = serialize(doc, { vernacular: "xx", analysis: "yy" });
    expect(out).toContain("Keep [a]{lang=seh} and edit. More");
  });
  it("a copied _it_ is not left next to a word it would then sit inside", () => {
    for (const [src, runIndex, edit] of [
      ["_it_ plain", 1, "Zplain"],
      ["x _it_ plain", 0, "xZ"],
    ] as const) {
      const doc = parse(`${fm}${src}\n`);
      const runs = runsOf(doc);
      (runs[runIndex] as { text: string }).text = edit;
      const out = serialize(doc);
      expect(parse(out).blocks.map((b) => ("runs" in b ? b.runs : []))).toEqual(
        doc.blocks.map((b) => ("runs" in b ? b.runs : [])),
      );
    }
  });
  it("a block nobody edited is copied as read whatever the options of the call say", () => {
    const text = `${fm}Keep [a [b]{bold}]{lang=seh} [c]{lang=ar}.\n\n| [a]{lang=seh} | c |\n|---|---|\n| d | e |\n`;
    const tableStyles = { header: "Table Header", row: "Table Row" };
    const doc = parse(text, { tableStyles });
    expect(
      serialize(doc, { vernacular: "xx", analysis: "yy", tableStyles: { header: "H", row: "R" } }),
    ).toBe(text);
  });
  it("an edited table cell is written alone: the other cells, the pipes and the padding stay (#419)", () => {
    const tableStyles = { header: "Table Header", row: "Table Row" };
    const text = `${fm}|  [a]{lang=seh}[b]{lang=seh}  |   c |\n| :---: |---|\n|  d    | e |\n`;
    const doc = parse(text, { tableStyles });
    const t = doc.blocks[0];
    if (t?.kind === "table" && t.rows[0]) t.rows[0][0] = [{ text: "zzzzzzzzzz", ws: "" }];
    expect(serialize(doc, { tableStyles })).toBe(text.replace("  d    |", "  zzzzzzzzzz    |"));
  });
  it("an edit inside a cell keeps the cell's other constructs, an escaped pipe and a wider column ragged", () => {
    const tableStyles = { header: "Table Header", row: "Table Row" };
    const text = `${fm}| h1 | h2 |\n|----|----|\n| [a]{lang=seh} x \\| y [b]{.v} | e |\n`;
    const doc = parse(text, { tableStyles });
    const t = doc.blocks[0];
    const cell = t?.kind === "table" ? t.rows[0]?.[0] : undefined;
    const run = cell?.find((r) => r.text.includes("x"));
    if (run) run.text = run.text.replace("x", "x|z");
    expect(serialize(doc, { tableStyles })).toBe(text.replace("x \\| y", "x\\|z \\| y"));
  });
  it("an empty cell that gets text is written between its pipes, and the rest of the row stays", () => {
    const tableStyles = { header: "Table Header", row: "Table Row" };
    const text = `${fm}|a|b|\n|---|---|\n|  |  c  |\n`;
    const doc = parse(text, { tableStyles });
    const t = doc.blocks[0];
    if (t?.kind === "table" && t.rows[0]) t.rows[0][0] = [{ text: "n", ws: "" }];
    expect(serialize(doc, { tableStyles })).toBe(text.replace("|  |  c  |", "| n |  c  |"));
  });
  it("a first run that starts like a block marker, and a U+2028, read back as written; a line feed is refused", () => {
    const tableStyles = { header: "Table Header", row: "Table Row" };
    const text = `${fm}| h | i |\n|---|---|\n| a [b]{lang=seh} | e |\n`;
    const edit = (to: string, at = 0) => {
      const doc = parse(text, { tableStyles });
      const t = doc.blocks[0];
      const cell = t?.kind === "table" ? t.rows[0]?.[0] : undefined;
      if (cell?.[at]) cell[at].text = to;
      return { doc, out: () => serialize(doc, { tableStyles }) };
    };
    for (const to of ["- a ", "# a ", "1. a ", "> a "]) {
      const { doc, out } = edit(to);
      const back = parse(out(), { tableStyles }).blocks[0];
      const was = doc.blocks[0];
      expect(back?.kind === "table" && was?.kind === "table" ? back.rows[0]?.[0] : null).toEqual(
        was?.kind === "table" ? was.rows[0]?.[0] : undefined,
      );
    }
    const ls = edit("a\u2028b ");
    const outText = ls.out();
    expect(outText.split("\n").length).toBe(text.split("\n").length);
    const back = parse(outText, { tableStyles }).blocks[0];
    expect(back?.kind === "table" ? back.rows[0]?.[0]?.[0]?.text : null).toBe("a\u2028b ");
    expect(() => edit("a\nb ").out()).toThrow(/line feed/);
  });
  it("a change of shape writes the table whole", () => {
    const tableStyles = { header: "Table Header", row: "Table Row" };
    const text = `${fm}|a  |b|\n|---|---|\n|  c  | d |\n`;
    const doc = parse(text, { tableStyles });
    const t = doc.blocks[0];
    if (t?.kind === "table") t.rows.push([[{ text: "x", ws: "" }], [{ text: "y", ws: "" }]]);
    expect(serialize(doc, { tableStyles })).toContain("| a | b |");
  });
});

describe("an edit changes only the bytes of the edited block", () => {
  const text = [
    "---",
    "fwmd: 1",
    'vernacular: "seh"',
    "---",
    "",
    "First [a]{zzz=1} [b [c]{q=1}]{lang=seh} paragraph.",
    "",
    "::: {lang=q q}",
    "",
    "literal fences",
    "",
    ":::",
    "",
    "## Heading {zzz=1}",
    "",
    "Last [x]{dir=bad} and [y]{.v}.",
    "",
  ].join("\n");
  const edited = (doc: FwmdDocument, i: number, to: string) => {
    const b = doc.blocks[i];
    if (b && "runs" in b) b.runs = [{ text: to, ws: "" }];
    return serialize(doc);
  };
  it("changing the heading leaves every other byte alone", () => {
    const doc = parse(text);
    const i = doc.blocks.findIndex((b) => b.kind === "heading");
    expect(i).toBeGreaterThan(0);
    const out = edited(doc, i, "New heading");
    expect(out).toBe(text.replace("## Heading {zzz=1}", "## New heading"));
  });
  it("changing the last paragraph leaves the earlier ones alone", () => {
    const doc = parse(text);
    const out = edited(doc, doc.blocks.length - 1, "Changed");
    expect(out).toBe(text.replace("Last [x]{dir=bad} and [y]{.v}.", "Changed"));
  });
  it("removing a block removes only it", () => {
    const doc = parse(text);
    doc.blocks.splice(doc.blocks.length - 1, 1);
    const out = serialize(doc);
    expect(out).toBe(text.slice(0, text.indexOf("Last [x]")).replace(/\n+$/, "\n"));
  });
  it("editing the front matter keeps the body", () => {
    const doc = parse(text);
    if (doc.frontMatter) doc.frontMatter.vernacular = "sw";
    doc.vernacular = "sw";
    const out = serialize(doc);
    expect(out).toContain('vernacular: "sw"');
    expect(out.slice(out.indexOf("First"))).toBe(text.slice(text.indexOf("First")));
  });
});

describe("edit one run, and everything outside its construct is byte for byte the same (#325)", () => {
  /** Every run the reader gave a source extent: its block, item and the source range of its construct. */
  function candidates(doc: FwmdDocument) {
    const src = doc.source;
    if (!src) return [];
    const out: { run: { text: string }; start: number; end: number }[] = [];
    let b = 0;
    for (const sg of src.segments) {
      let at = 0;
      for (let k = 0; k < sg.blocks.length; k++) {
        const block = doc.blocks[b++];
        if (!block) continue;
        for (const it of itemsOf(block)) {
          const source = sg.items[at++];
          if (!source || source.extents.length !== it.runs.length) continue;
          // Runs whose extents overlap came from one construct: the window is their union.
          const windows: { from: number; to: number; start: number; end: number }[] = [];
          source.extents.forEach(([s, e], i) => {
            const w = windows.at(-1);
            if (w && s < w.end) {
              w.to = i + 1;
              w.end = Math.max(w.end, e);
            } else windows.push({ from: i, to: i + 1, start: s, end: e });
          });
          for (const w of windows)
            for (let i = w.from; i < w.to; i++) {
              // A picture's run is the object character; its text is not a thing to edit.
              const run = it.runs[i] as Run;
              if (run.picture !== undefined || run.newPicture !== undefined) continue;
              out.push({ run, start: w.start, end: w.end });
            }
        }
      }
    }
    return out;
  }

  /** The runs of every item of a document, in order: what a reader must give back for the text we wrote. */
  const allRuns = (doc: FwmdDocument) =>
    JSON.stringify(doc.blocks.flatMap((b) => itemsOf(b).map((it) => normRuns(it.runs))));

  /** One edit of a run's text: append, prepend, insert in the middle, delete a space, or add punctuation. */
  function edit(text: string, r: () => number): string {
    const k = Math.floor(r() * 5);
    if (k === 0) return `${text}Z`;
    if (k === 1) return `Z${text}`;
    if (k === 2) {
      const at = Math.floor(text.length / 2);
      return `${text.slice(0, at)}Z${text.slice(at)}`;
    }
    if (k === 3) {
      const at = r() < 0.5 ? text.indexOf(" ") : text.lastIndexOf(" ");
      return at >= 0 && text.length > 1 ? text.slice(0, at) + text.slice(at + 1) : `${text}Z`;
    }
    return r() < 0.5 ? `${text}.` : `(${text}`;
  }

  /** Edits one run of each generated file; counts the files where only that construct's bytes changed and the output reads back as the edited model. */
  function editEach(count: number, seed: number) {
    const r = rng(seed);
    const bad: string[] = [];
    let edited = 0;
    let kept = 0;
    for (let i = 0; i < count; i++) {
      const text = document(r);
      const doc = parse(text);
      const cands = candidates(doc);
      if (cands.length === 0) continue;
      const pick = cands[Math.floor(r() * cands.length)] as (typeof cands)[number];
      const next = edit(pick.run.text, r);
      if (next === "") continue;
      pick.run.text = next;
      edited++;
      const out = serialize(doc);
      const bytes =
        out.startsWith(text.slice(0, pick.start)) &&
        out.endsWith(text.slice(pick.end)) &&
        out !== text;
      const reads = allRuns(parse(out)) === allRuns(doc);
      if (bytes && reads) kept++;
      else if (bad.length < 6)
        bad.push(
          `${bytes ? "reads differently" : "bytes moved"}: ${JSON.stringify(text)} edit [${pick.start},${pick.end}) -> ${JSON.stringify(pick.run.text)} -> ${JSON.stringify(out)}`,
        );
    }
    return { bad, edited, kept };
  }

  it("2,000 well-formed files, one run edited in each: every other byte is the same", {
    timeout: 120_000,
  }, () => {
    ATTRS = ["lang=seh", ".v", ".a", "bold", "zzz=1", ".extra", "#id", "lang=ar dir=rtl", "q=1"];
    WORDS = ["a", "word", "x y", "**b**", "*i*", "kitabu", "كتاب", "1234", "a_b"];
    // `[ref]` is text with brackets the writer would escape; next to a span the writer rewrites the run whole.
    LINKS = LINKS_ALL.filter((l) => l !== "[ref]");
    // A single line end between blocks is a soft break the reader folds into a paragraph (a table row under a line of text).
    GAPS = ["\n\n", "\n\n\n"];
    try {
      const { bad, edited, kept } = editEach(2000, 20261215);
      expect(bad).toEqual([]);
      expect(kept).toBe(edited);
      expect(edited).toBeGreaterThan(1500);
    } finally {
      ATTRS = ATTRS_ALL;
      WORDS = WORDS_ALL;
      LINKS = LINKS_ALL;
      GAPS = ["\n\n", "\n\n", "\n\n\n", "\n"];
    }
  });

  it("2,000 files of every odd shape: most keep every other byte, and none throws", {
    timeout: 120_000,
  }, () => {
    const { edited, kept } = editEach(2000, 20261216);
    expect(edited).toBeGreaterThan(1000);
    // A run beside markup the reader would read differently is written whole instead (a canonical block).
    console.log(
      `odd shapes: ${kept} of ${edited} edits kept every other byte and read back as the model (${((100 * kept) / edited).toFixed(1)}%)`,
    );
    expect(kept / edited).toBeGreaterThan(0.95);
  });
});

describe("edit one table cell, and every byte outside the cell is the same (#419)", () => {
  const tableStyles = { header: "Table Header", row: "Table Row" };
  const cellWords = ["a", "word", "x y", "**b**", "*i*", "kitabu", "كتاب", "1234", "a_b", "p\\|q"];
  const cellSpans = ["[a]{lang=seh}", "[x y]{.v}", "[b [c]{q=1}]{lang=seh}", "[w]{zzz=1}"];
  function cellText(r: () => number, odd: boolean): string {
    if (odd && r() < 0.12) return "";
    const n = 1 + Math.floor(r() * 3);
    return Array.from({ length: n }, () =>
      r() < 0.4
        ? (cellSpans[Math.floor(r() * cellSpans.length)] as string)
        : (cellWords[Math.floor(r() * cellWords.length)] as string),
    ).join(r() < 0.3 ? "" : " ");
  }
  function tableDoc(r: () => number, odd: boolean): string {
    const cols = 1 + Math.floor(r() * 4);
    const rows = 1 + Math.floor(r() * 3);
    const style = Math.floor(r() * (odd ? 4 : 3));
    const grid = Array.from({ length: rows + 1 }, () =>
      Array.from({ length: cols }, () => cellText(r, odd)),
    );
    const widths = Array.from({ length: cols }, (_, c) =>
      Math.max(3, ...grid.map((row) => (row[c] as string).length)),
    );
    const pad = (txt: string, c: number) =>
      style === 0
        ? ` ${txt} `
        : style === 1
          ? txt
          : style === 2
            ? ` ${txt.padEnd(widths[c] as number)} `
            : `${" ".repeat(Math.floor(r() * 3))}${txt}${" ".repeat(Math.floor(r() * 4))}`;
    const row = (cells: string[]) => `|${cells.map(pad).join("|")}|`;
    const delim = Array.from({ length: cols }, (_, c) => {
      const d = odd && r() < 0.3 ? ":---:" : "-".repeat(3);
      return style === 2 ? ` ${d.padEnd(widths[c] as number, "-")} ` : d;
    });
    const lines = [row(grid[0] as string[]), `|${delim.join("|")}|`, ...grid.slice(1).map(row)];
    const fm = r() < 0.5 ? "---\nfwmd: 1\nvernacular: seh\n---\n\n" : "";
    return `${fm}${r() < 0.5 ? `Before ${line(r)}\n\n` : ""}${lines.join("\n")}\n${r() < 0.5 ? `\nAfter ${line(r)}\n` : ""}`;
  }
  const cellsOf = (doc: FwmdDocument) =>
    JSON.stringify(
      doc.blocks.flatMap((b) =>
        b.kind === "table"
          ? [...b.header, ...b.rows.flat()].map((cell) =>
              normRuns(cell.filter((x) => x.text !== "")),
            )
          : [],
      ),
    );
  function run(count: number, seed: number, odd: boolean) {
    const r = rng(seed);
    const bad: string[] = [];
    let edited = 0;
    let kept = 0;
    let narrow = 0;
    for (let i = 0; i < count; i++) {
      const text = tableDoc(r, odd);
      const doc = parse(text, { tableStyles });
      const src = doc.source;
      if (!src) continue;
      const cands: { runs: Run[]; cell: [number, number]; start: number; end: number }[] = [];
      let b = 0;
      for (const sg of src.segments) {
        let at = 0;
        for (let k = 0; k < sg.blocks.length; k++) {
          const block = doc.blocks[b++];
          if (block?.kind === "table") {
            for (const cell of [...block.header, ...block.rows.flat()]) {
              const s = sg.items[at++];
              if (s?.cell && cell.length > 0)
                cands.push({ runs: cell, cell: s.cell, start: s.start, end: s.end });
            }
          } else at += block ? itemsOf(block).length : 0;
        }
      }
      if (cands.length === 0) continue;
      const pick = cands[Math.floor(r() * cands.length)] as (typeof cands)[number];
      const k = Math.floor(r() * 10);
      // A block marker goes on the cell's first run, where it could open a list, a heading or a quote.
      const target = (
        k === 4 ? pick.runs[0] : pick.runs[Math.floor(r() * pick.runs.length)]
      ) as Run;
      const mid = Math.floor(target.text.length / 2);
      const markers = ["- ", "# ", "1. ", "> ", "+ ", "1) ", "a. ", "## "];
      const was = target.text;
      target.text =
        k === 0
          ? `${target.text}Z`
          : k === 1
            ? `Z${target.text}`
            : k === 2
              ? `${target.text}|`
              : k === 3
                ? `${target.text}\\`
                : k === 4
                  ? `${markers[Math.floor(r() * markers.length)]}${target.text}`
                  : k === 5
                    ? `${target.text.slice(0, mid)}\u2028${target.text.slice(mid)}`
                    : k === 6
                      ? `\u2028${target.text}`
                      : k === 7
                        ? `${target.text}\u2028`
                        : k === 8
                          ? target.text.replace(" ", "")
                          : "";
      if (target.text === was) continue;
      edited++;
      const out = serialize(doc, { tableStyles });
      const bytes =
        out.startsWith(text.slice(0, pick.cell[0])) &&
        out.endsWith(text.slice(pick.cell[1])) &&
        out !== text;
      const reads = cellsOf(parse(out, { tableStyles })) === cellsOf(doc);
      if (bytes && reads) {
        kept++;
        if (out.startsWith(text.slice(0, pick.start)) && out.endsWith(text.slice(pick.end)))
          narrow++;
      } else if (bad.length < 6)
        bad.push(
          `${bytes ? "reads differently" : "bytes moved"}: ${JSON.stringify(text)} -> ${JSON.stringify(out)}`,
        );
    }
    return { bad, edited, kept, narrow };
  }
  it("2,000 well-formed tables, one cell edited in each", { timeout: 120_000 }, () => {
    const { bad, edited, kept, narrow } = run(2000, 20261217, false);
    console.log(
      `tables: ${kept} of ${edited} edits kept every byte outside the cell (${narrow} outside the construct)`,
    );
    expect(bad).toEqual([]);
    expect(kept).toBe(edited);
    expect(edited).toBeGreaterThan(1500);
  });
  it("2,000 tables of every odd shape: most keep every byte outside the cell", {
    timeout: 120_000,
  }, () => {
    const { edited, kept, narrow } = run(2000, 20261218, true);
    expect(edited).toBeGreaterThan(1000);
    console.log(
      `odd table shapes: ${kept} of ${edited} edits kept every other byte (${((100 * kept) / edited).toFixed(1)}%), ${narrow} even outside the construct`,
    );
    expect(kept / edited).toBeGreaterThan(0.95);
  });
});
