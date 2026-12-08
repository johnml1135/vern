import { beforeAll, describe, expect, it } from "vitest";
import { createCodeExtractors, type Extractor } from "../src/index.ts";
import { nodeModulesLoader } from "./code-wasm.ts";

/**
 * Independent oracle: the generator writes each file from pieces whose decoded text and raw
 * spelling it chose itself, so the expected spans, and the raw slice every decoded character must
 * map back to, never come from the extractor. Lost text (a missing character, a skipped span) and
 * leaked syntax (a quote, marker, escape or interpolation in `text`) both change the comparison.
 */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `[decoded, raw]`: what one piece of the text decodes to and how the file spells it. */
type Piece = readonly [string, string];
interface Expect {
  pieces: Piece[];
}
interface Gen {
  src: string;
  expect: Expect[];
}

const WORDS = [
  "kitabu",
  "hello",
  "wörld",
  "naïve",
  "漢字",
  "😀",
  "done",
  "ripe",
  "the",
  "Baraka",
  "ngombe",
];
const LETTER_WORDS = WORDS.filter((w) => w !== "😀");
const LITERALS: Piece[] = [
  ["é", "é"],
  ["😀", "😀"],
  ["漢", "漢"],
  [",", ","],
  [".", "."],
  ["-", "-"],
];

class Gen_ {
  readonly r: () => number;
  constructor(r: () => number) {
    this.r = r;
  }
  pick<T>(xs: readonly T[]): T {
    return xs[Math.floor(this.r() * xs.length)] as T;
  }
  int(n: number) {
    return Math.floor(this.r() * n);
  }
  /** Prose of 3-8 words, with escapes and special pieces from `table` between them. */
  prose(table: readonly Piece[], allowApostrophe: boolean, nest = false): Piece[] {
    const first = this.pick(LETTER_WORDS);
    const second = this.pick(LETTER_WORDS);
    const out: Piece[] = [
      [first, first],
      [" ", " "],
      [second, second],
      [" ", " "],
    ];
    const n = 2 + this.int(5);
    for (let i = 0; i < n; i++) {
      const w = this.pick(WORDS);
      out.push([w, w]);
      if (table.length > 0 && this.r() < 0.35) out.push(this.pick(table));
      if (this.r() < 0.2) out.push(this.pick(LITERALS));
      if (allowApostrophe && this.r() < 0.1) out.push(["'", "'"]);
      out.push([" ", " "]);
      if (nest && this.r() < 0.3) {
        // Rust nests block comments: the inner markers are markup, the inner words are prose.
        const inner = this.pick(LETTER_WORDS);
        out.push(["", "/*"], [" ", " "], [inner, inner], [" ", " "], ["", "*/"], [" ", " "]);
      }
    }
    const last = this.pick(LETTER_WORDS);
    out.push([last, last]);
    return out;
  }
}

const raw = (ps: readonly Piece[]) => ps.map((p) => p[1]).join("");

interface Lang {
  id: string;
  gen(g: Gen_): Gen;
}

function join(items: Gen[], filler: string[], g: Gen_): Gen {
  const lines: string[] = [];
  const expect: Expect[] = [];
  for (const it of items) {
    lines.push(it.src);
    expect.push(...it.expect);
    // A code line between items keeps comment blocks from merging.
    lines.push(g.pick(filler));
  }
  return { src: lines.join("\n") + (g.r() < 0.5 ? "\n" : ""), expect };
}

const DECOYS_C = [
  'const k = "userName";',
  'const u = "https://example.com/a/b";',
  'const p = "./src/my file.ts";',
  'const f = "%s: %d";',
  'const f2 = "{0} {1}";',
  'const d = "yyyy-MM-dd HH:mm";',
  'const e = "a === b";',
  'const c = "Cancel";',
  "const i = 'snake_case_id';",
];

/** Comment prose has no escapes: markers and indentation are the only markup. */
function lineComments(g: Gen_, marker: string, join_ = "\n"): Gen {
  const lines = 1 + g.int(3);
  const indent = " ".repeat(g.int(4));
  const text: Piece[][] = [];
  for (let i = 0; i < lines; i++) text.push(g.prose([], true));
  const src = text.map((l) => `${indent}${marker}${g.pick(["", " ", "  "])}${raw(l)}`).join(join_);
  const pieces: Piece[] = [];
  text.forEach((l, i) => {
    if (i > 0) pieces.push(["\n", "\n"]);
    pieces.push(...l);
  });
  return { src, expect: [{ pieces }] };
}

function blockComment(g: Gen_, doc: boolean, nest = false): Gen {
  const lines = 1 + g.int(3);
  const text: Piece[][] = [];
  for (let i = 0; i < lines; i++) text.push(g.prose([], true, nest));
  const open = doc ? "/**" : "/*";
  let src: string;
  if (lines === 1 && g.r() < 0.5) src = `${open} ${raw(text[0] as Piece[])} */`;
  else src = [open, ...text.map((l) => ` * ${raw(l)}`), " */"].join("\n");
  const pieces: Piece[] = [];
  text.forEach((l, i) => {
    if (i > 0) pieces.push(["\n", "\n"]);
    pieces.push(...l);
  });
  return { src, expect: [{ pieces }] };
}

const TS: Lang = {
  id: "typescript",
  gen(g) {
    const items: Gen[] = [];
    for (let i = 0; i < 6; i++) {
      const k = g.int(7);
      if (k === 0) items.push(lineComments(g, "//"));
      else if (k === 1) items.push(blockComment(g, g.r() < 0.5));
      else if (k === 6) items.push({ src: g.pick(DECOYS_C), expect: [] });
      else {
        const q = g.pick(['"', "'", "`"]);
        const table: Piece[] = [
          ["\n", "\\n"],
          ["\t", "\\t"],
          ["\\", "\\\\"],
          ["é", "\\u00e9"],
          ["😀", "\\u{1F600}"],
          ["😀", "\\uD83D\\uDE00"],
          ["A", "\\x41"],
          [q, `\\${q}`],
        ];
        // biome-ignore lint/suspicious/noTemplateCurlyInString: generated JS source text
        if (q === "`") table.push(["", "${n}"], ["", "${f(`x ${y}`)}"], ["$", "\\$"]);
        const ps = g.prose(table, q !== "'");
        items.push({ src: `const s = ${q}${raw(ps)}${q};`, expect: [{ pieces: ps }] });
      }
    }
    return join(items, ["const x = 1;", "foo();"], g);
  },
};

const PY: Lang = {
  id: "python",
  gen(g) {
    const items: Gen[] = [];
    for (let i = 0; i < 6; i++) {
      const k = g.int(6);
      if (k === 0) items.push(lineComments(g, "#"));
      else if (k === 1) {
        const text = [g.prose([], true), g.prose([], true)];
        const body = `${raw(text[0] as Piece[])}\n    ${raw(text[1] as Piece[])}`;
        items.push({
          src: `def f():\n    """${body}\n    """\n    pass`,
          expect: [{ pieces: [...(text[0] as Piece[]), ["\n", "\n"], ...(text[1] as Piece[])] }],
        });
      } else if (k === 5)
        items.push({
          src: g.pick([
            'k = "userName"',
            'u = "https://example.com/a"',
            'f = "%s: %d"',
            'b = b"two words here"',
            "c = 'Cancel'",
          ]),
          expect: [],
        });
      else {
        const style = g.pick(["plain", "single", "raw", "f", "triple"]);
        const table: Piece[] = [
          ["\n", "\\n"],
          ["\t", "\\t"],
          ["\\", "\\\\"],
          ["é", "\\xe9"],
          ["é", "\\u00e9"],
          ["😀", "\\U0001F600"],
          ["A", "\\101"],
        ];
        let q = '"';
        let prefix = "";
        let tbl = table;
        if (style === "single") q = "'";
        if (style === "triple") q = '"""';
        if (style === "raw") {
          prefix = "r";
          tbl = [
            ["\\", "\\"],
            ["n", "n"],
          ];
        }
        if (style === "f") {
          prefix = "f";
          tbl = [...table, ["", "{x}"], ["", "{x!r:>{w}}"], ["{", "{{"], ["}", "}}"]];
        }
        if (style === "plain") tbl = [...table, ['"', '\\"']];
        if (style === "single") tbl = [...table, ["'", "\\'"]];
        const ps = g.prose(tbl, style !== "single");
        items.push({ src: `s = ${prefix}${q}${raw(ps)}${q}`, expect: [{ pieces: ps }] });
      }
    }
    return join(items, ["x = 1", "foo()"], g);
  },
};

const CS: Lang = {
  id: "csharp",
  gen(g) {
    const items: Gen[] = [];
    for (let i = 0; i < 6; i++) {
      const k = g.int(7);
      if (k === 0) items.push(lineComments(g, g.pick(["//", "///"])));
      else if (k === 1) items.push(blockComment(g, false));
      else if (k === 6)
        items.push({ src: g.pick(DECOYS_C.map((d) => d.replace("const", "var"))), expect: [] });
      else {
        const style = g.pick(["plain", "verbatim", "interp", "raw"]);
        const table: Piece[] = [
          ["\n", "\\n"],
          ["\t", "\\t"],
          ["\\", "\\\\"],
          ["é", "\\u00e9"],
          ["😀", "\\U0001F600"],
          ['"', '\\"'],
        ];
        let tbl = table;
        let pre = "";
        if (style === "raw") {
          const ps = g.prose(
            [
              ['"', '"'],
              ["\\", "\\"],
            ],
            true,
          );
          items.push({ src: `var s = """${raw(ps)}""";`, expect: [{ pieces: ps }] });
          continue;
        }
        if (style === "verbatim") {
          pre = "@";
          tbl = [
            ['"', '""'],
            ["\\", "\\"],
            ["\n", "\n"],
          ];
        }
        if (style === "interp") {
          pre = "$";
          tbl = [...table, ["", "{n}"], ["{", "{{"], ["}", "}}"]];
        }
        const ps = g.prose(tbl, true);
        items.push({ src: `var s = ${pre}"${raw(ps)}";`, expect: [{ pieces: ps }] });
      }
    }
    return join(items, ["var x = 1;", "Foo();"], g);
  },
};

const RUST: Lang = {
  id: "rust",
  gen(g) {
    const items: Gen[] = [];
    for (let i = 0; i < 6; i++) {
      const k = g.int(7);
      if (k === 0) items.push(lineComments(g, g.pick(["//", "///", "//!"])));
      else if (k === 1) items.push(blockComment(g, g.r() < 0.5, true));
      else if (k === 6)
        items.push({
          src: g.pick([
            'let k = "userName";',
            'let u = "https://example.com/a";',
            'let f = "{} {:?}";',
            'let b = b"two words here";',
            'let c = "Cancel";',
          ]),
          expect: [],
        });
      else if (g.r() < 0.3) {
        const ps = g.prose(
          [
            ['"', '"'],
            ["\\", "\\"],
          ],
          true,
        );
        items.push({ src: `let s = r#"${raw(ps)}"#;`, expect: [{ pieces: ps }] });
      } else {
        const table: Piece[] = [
          ["\n", "\\n"],
          ["\t", "\\t"],
          ["\\", "\\\\"],
          ["é", "\\u{e9}"],
          ["😀", "\\u{1F600}"],
          ["A", "\\x41"],
          ['"', '\\"'],
        ];
        const ps = g.prose(table, true);
        items.push({ src: `let s = "${raw(ps)}";`, expect: [{ pieces: ps }] });
      }
    }
    return join(items, ["let x = 1;", "foo();"], g);
  },
};

let ex: Record<string, Extractor>;
beforeAll(async () => {
  ex = await createCodeExtractors(nodeModulesLoader);
}, 60_000);

describe.each([TS, PY, CS, RUST])("code extractor oracle: $id", (lang) => {
  it("finds exactly the generated prose and maps every character back to its raw spelling", () => {
    for (let seed = 1; seed <= 150; seed++) {
      const g = new Gen_(rng(seed * 7919));
      const gen = lang.gen(g);
      // Every third file uses CRLF line ends; a decoded "\n" then spells "\r\n" in the raw file.
      const crlf = seed % 3 === 0;
      const src = crlf ? gen.src.replace(/\n/g, "\r\n") : gen.src;
      const want: Expect[] = crlf
        ? gen.expect.map((e) => ({
            pieces: e.pieces.map(([d, r]) => [d, r.replace(/\n/g, "\r\n")] as Piece),
          }))
        : gen.expect;
      const spans = (ex[lang.id] as Extractor).extract(src).spans;
      const ctx = `seed ${seed}\n${src}`;
      expect(
        spans.map((s) => s.text),
        ctx,
      ).toEqual(want.map((w) => w.pieces.map((p) => p[0]).join("")));
      spans.forEach((s, si) => {
        let d = 0;
        for (const [decoded, spelling] of (want[si] as Expect).pieces) {
          if (decoded.length === 0) continue;
          const [a, b] = s.map.rangeToRaw([d, d + decoded.length]);
          expect(src.slice(a, b), `${ctx}\npiece ${JSON.stringify(decoded)} at ${d}`).toBe(
            spelling,
          );
          expect(src.slice(s.map.toRaw(d), s.map.toRaw(d) + 1), ctx).toBe(spelling.slice(0, 1));
          d += decoded.length;
        }
        expect(d).toBe(s.text.length);
      });
    }
  });
});
