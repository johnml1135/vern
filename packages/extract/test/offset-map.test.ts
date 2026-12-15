import { decodeNamedCharacterReference } from "decode-named-character-reference";
import { describe, expect, it } from "vitest";
import type { Span } from "../src/index.ts";
import { SegmentPool } from "../src/offset-map.ts";
import {
  androidStringsExtractor,
  fwmdExtractor,
  jsonExtractor,
  markdownExtractor,
  OffsetMapBuilder,
  plainTextExtractor,
  usfmExtractor,
  xliffExtractor,
  xmlExtractor,
} from "../src/index.ts";

/** Small seeded PRNG (mulberry32); no property-testing dependency needed. */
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

const PIECES = [
  "word",
  "kitabu",
  "a",
  " ",
  " ",
  "\n",
  "\r\n",
  "\n\n",
  "\\*",
  "\\_",
  "&amp;",
  "&#x1F600;",
  "&#65;",
  "&lt;",
  "**",
  "*",
  "_",
  "`code`",
  "[l](http://x.y/z)",
  "😀",
  "é",
  "漢字",
  "<b>",
  "# ",
  "> ",
  "- ",
];

function randomDoc(r: () => number): string {
  let s = "";
  const n = 1 + Math.floor(r() * 25);
  for (let i = 0; i < n; i++) s += PIECES[Math.floor(r() * PIECES.length)];
  return s;
}

/** The raw character(s) at toRaw(i) must be what produced decoded unit i. */
function checkRoundTrip(raw: string, span: Span): void {
  const { text, map } = span;
  expect(span.raw[0]).toBeLessThanOrEqual(span.raw[1]);
  for (let i = 0; i < text.length; i++) {
    const at = map.toRaw(i);
    const ch = raw[at];
    const [rs, re] = map.rangeToRaw([i, i + 1]);
    expect(rs).toBe(at);
    expect(rs).toBeGreaterThanOrEqual(span.raw[0]);
    expect(re).toBeLessThanOrEqual(span.raw[1]);
    const piece = raw.slice(rs, re);
    if (piece.length === 1) {
      // USFM `~` decodes to a no-break space.
      expect(piece === "~" ? "\u00A0" : piece).toBe(text[i]);
    } else {
      // A USFM verse boundary: one inserted space mapped to the `\\v` marker.
      if (piece.startsWith("\\v ") && text[i] === " ") continue;
      // An escape: backslash or character reference, decoding to this unit's code point.
      expect(ch === "\\" || ch === "&").toBe(true);
      if (ch === "\\") expect(piece).toBe(`\\${text[i]}`);
      else {
        // The reference must decode to the span's unit(s) at i.
        const m = /^&(#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z0-9]+);$/.exec(piece);
        expect(m).not.toBeNull();
        const body = m?.[1] as string;
        const decoded = body.startsWith("#")
          ? String.fromCodePoint(
              Number(body[1] === "x" || body[1] === "X" ? `0${body.slice(1)}` : body.slice(1)),
            )
          : (decodeNamedCharacterReference(body) as string);
        expect(
          text.startsWith(
            decoded,
            i - (decoded.length > 1 && i > 0 && text.startsWith(decoded, i - 1) ? 1 : 0),
          ),
        ).toBe(true);
      }
    }
  }
  expect(map.rangeToRaw([0, text.length])).toEqual([span.raw[0], span.raw[1]]);
  for (let k = 1; k < map.checkpoints.length; k++) {
    const prev = map.checkpoints[k - 1] as readonly [number, number];
    const cur = map.checkpoints[k] as readonly [number, number];
    expect(cur[0]).toBeGreaterThan(prev[0]);
    expect(cur[1]).toBeGreaterThan(prev[1]);
  }
}

describe("OffsetMap round trip (seeded)", () => {
  it("random units", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed);
      const b = new OffsetMapBuilder();
      const units: { text: string; raw: number; rawLength: number }[] = [];
      let raw = Math.floor(r() * 10);
      let decoded = "";
      const count = 1 + Math.floor(r() * 30);
      for (let i = 0; i < count; i++) {
        raw += r() < 0.3 ? Math.floor(r() * 5) : 0; // skipped syntax
        const esc = r() < 0.3;
        const text = esc ? (r() < 0.5 ? "&" : "😀") : "x";
        const rawLength = esc ? 2 + Math.floor(r() * 8) : 1;
        const u = { text, raw, rawLength };
        units.push(u);
        b.push(u);
        decoded += text;
        raw += rawLength;
      }
      const map = b.build();
      let i = 0;
      for (const u of units) {
        for (let k = 0; k < u.text.length; k++)
          expect(map.toRaw(i + k)).toBe(u.rawLength === u.text.length ? u.raw + k : u.raw);
        const [s, e] = map.rangeToRaw([i, i + u.text.length]);
        expect([s, e]).toEqual([u.raw, u.raw + u.rawLength]);
        i += u.text.length;
      }
      expect(i).toBe(decoded.length);
      expect(() => map.toRaw(decoded.length + 1)).toThrow(RangeError);
    }
  });

  it("markdown and fwmd extractors on random documents", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const raw = randomDoc(rng(seed));
      for (const ex of [plainTextExtractor, markdownExtractor, fwmdExtractor]) {
        for (const span of ex.extract(raw).spans) {
          try {
            checkRoundTrip(raw, span);
          } catch (e) {
            throw new Error(`${ex.id} seed ${seed} raw ${JSON.stringify(raw)}: ${e}`);
          }
        }
      }
    }
  }, 30_000);
});

const USFM_PIECES = [
  "word", "kitabu", " ", "\n", "\r\n", "~", "//", "😀", "é", "|", "\\p ", "\\q1\n", "\\v 12 ",
  "\\c 3\n", "\\w ", "\\w*", "\\+nd ", "\\+nd*", "\\f + \\ft note\\f*", "\\x - \\xo 1\\x*",
  "\\fig a|b\\fig*", "\\id X\n", "\\qt-s |sid=\"a\"\\*", "\\ts\\*", "\\zfoo ", "\\", "\\f ",
]; // biome-ignore format: a table

describe("usfm extractor round trip (seeded)", () => {
  it("random documents", () => {
    for (let seed = 1; seed <= 600; seed++) {
      const r = rng(seed);
      let raw = "";
      const n = 1 + Math.floor(r() * 25);
      for (let i = 0; i < n; i++) raw += USFM_PIECES[Math.floor(r() * USFM_PIECES.length)];
      for (const span of usfmExtractor.extract(raw).spans) {
        try {
          checkRoundTrip(raw, span);
        } catch (e) {
          throw new Error(`usfm seed ${seed} raw ${JSON.stringify(raw)}: ${e}`);
        }
      }
    }
  });
});

/** Prose is never lost: unique tokens placed in prose contexts all survive; non-prose tokens never do. */
describe("usfm content invariant (seeded)", () => {
  it("keeps every prose token and drops every noise token", () => {
    for (let seed = 1; seed <= 600; seed++) {
      const r = rng(seed);
      const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)] as T;
      let raw = "\\id ZZid\n\\toc3 ZZh\n";
      const tokens: string[] = [];
      let k = 0;
      const next = () => {
        const t = `Pw${seed}x${k++}`;
        tokens.push(t);
        return t;
      };
      const n = 1 + Math.floor(r() * 12);
      for (let i = 0; i < n; i++) {
        raw += pick(["\\p ", "\\q1 ", "\\v 1 ", "\\c 2\n\\cp ZZcp\n\\p ", "\\m\n"]);
        const m = 1 + Math.floor(r() * 4);
        for (let j = 0; j < m; j++) {
          const t = next();
          raw += pick([
            () => t,
            () => `\\nd ${t}\\nd*`,
            () => `\\w ${t}|lemma="ZZattr"\\w*`,
            () => `a|${t}`,
            () => `http://ex.org/${t}`,
            () => `\\xyz ${t}\\xyz*`,
            () => `${t}\\v 7 ${next()}`,
            () => `${t}\\f + \\ft ZZf\\f*`,
            () => `${t}\\x - \\xo ZZx\\x*`,
            () => `${t}\\fig |ZZfig="a"\\fig*`,
            () => `\\fig ${next()}|src="ZZfig"\\fig* ${t}`,
            () => `${t}\\ior ZZior\\ior*`,
            () => `${t}\\f + \\ft ZZunclosed\n\\v 8 ${next()}`,
            () => `${t}\n\\rem ZZrem\n\\restore ZZres\n\\p`,
          ])();
          raw += pick([" ", "\n", " ", "\r\n"]);
        }
      }
      const spans = usfmExtractor.extract(raw).spans;
      // Notes are their own spans; the rest (prose, labels, captions) must keep every token and no noise.
      const joined = spans
        .filter((s) => s.role !== "note")
        .map((s) => s.text)
        .join("\n");
      const notes = spans
        .filter((s) => s.role === "note")
        .map((s) => s.text)
        .join("\n");
      expect(notes, `seed ${seed} note leaked a reference in ${JSON.stringify(raw)}`).not.toMatch(
        /ZZx|ZZfig|ZZior|ZZattr/,
      );
      for (const t of tokens) {
        expect(joined, `seed ${seed} missing ${t} in ${JSON.stringify(raw)}`).toMatch(
          new RegExp(`(?<![A-Za-z0-9])${t}(?![A-Za-z0-9])`),
        );
      }
      expect(joined, `seed ${seed} leaked noise in ${JSON.stringify(raw)}`).not.toMatch(/ZZ/);
    }
  });
});

/** Every decoded unit maps to a raw piece that decodes back to it (a surrogate half maps to its pair). */
function checkDecodedRoundTrip(raw: string, span: Span, decode: (piece: string) => string): void {
  const { text, map } = span;
  for (let i = 0; i < text.length; i++) {
    const [rs, re] = map.rangeToRaw([i, i + 1]);
    expect(rs).toBe(map.toRaw(i));
    expect(rs).toBeGreaterThanOrEqual(span.raw[0]);
    expect(re).toBeLessThanOrEqual(span.raw[1]);
    const d = decode(raw.slice(rs, re));
    const half =
      d.length === 2 && i > 0 && text.startsWith(d, i - 1) && text.charCodeAt(i) >= 0xdc00;
    expect(text.startsWith(d, half ? i - 1 : i)).toBe(true);
  }
  expect(map.rangeToRaw([0, text.length])).toEqual([span.raw[0], span.raw[1]]);
  for (let k = 1; k < map.checkpoints.length; k++) {
    const prev = map.checkpoints[k - 1] as readonly [number, number];
    const cur = map.checkpoints[k] as readonly [number, number];
    expect(cur[0]).toBeGreaterThan(prev[0]);
    expect(cur[1]).toBeGreaterThan(prev[1]);
  }
}

/** A generated piece: raw spelling and decoded text per segment, so expectations are independent. */
interface Seg {
  r: string;
  d: string;
}
const lit = (r: string, d = r): Seg[] => [{ r, d }];
const XML_PIECES: Seg[][] = [
  lit("word"),
  lit("kitabu"),
  lit(" "),
  lit("\n"),
  lit("\r\n", "\n"),
  lit("&amp;", "&"),
  lit("&lt;", "<"),
  lit("&#x1F600;", "\u{1F600}"),
  lit("&#65;", "A"),
  lit("&quot;", '"'),
  lit("&nbsp;"),
  lit("&"),
  lit("😀"),
  lit("é"),
  lit("漢字"),
  lit("<!-- c > d -->", ""),
  lit("<?pi a>b?>", ""),
  [
    { r: "<![CDATA[", d: "" },
    { r: "a\r\nb", d: "a\nb" },
    { r: "<&>", d: "<&>" },
    { r: "\rz", d: "\nz" },
    { r: "]]>", d: "" },
  ],
];

/** Android pieces: no two spaces may touch (unquoted runs collapse), so " " is guarded below. */
const ANDROID_PIECES: Seg[][] = [
  lit("word"),
  lit("\\n", "\n"),
  lit("\\'", "'"),
  lit("\\@", "@"),
  lit("\\u00e9", "é"),
  lit("&amp;", "&"),
  // An escaped tag is markup only when it pairs up (a lone `&lt;b&gt;` is text, see the Android tests).
  [
    { r: "&lt;b&gt;", d: "" },
    { r: "z", d: "z" },
    { r: "&lt;/b&gt;", d: "" },
  ],
  lit("%1$s", ""),
  lit("%%", ""),
  lit("😀"),
  [
    { r: "<![CDATA[", d: "" },
    { r: "x", d: "x" },
    { r: "<i>", d: "" },
    { r: "y", d: "y" },
    { r: "</i>", d: "" },
    { r: "]]>", d: "" },
  ],
];

const XLIFF_PIECES: Seg[][] = [
  ...XML_PIECES,
  [
    { r: '<g id="1" x="a>b">', d: "" },
    { r: "in", d: "in" },
    { r: "</g>", d: "" },
  ],
];

interface Generated {
  raw: string;
  expected: string;
  lead: number;
  segs: { rs: number; re: number; ds: number; d: string }[];
}

function generate(
  r: () => number,
  pieces: readonly Seg[][],
  open: string,
  close: string,
  spacesOnly = false,
): Generated {
  let raw = open;
  let expected = "";
  const segs: Generated["segs"] = [];
  const n = 1 + Math.floor(r() * 20);
  for (let i = 0; i < n; i++) {
    const piece = pieces[Math.floor(r() * pieces.length)] as Seg[];
    for (const sg of piece) {
      segs.push({ rs: raw.length, re: raw.length + sg.r.length, ds: expected.length, d: sg.d });
      raw += sg.r;
      expected += sg.d;
    }
  }
  const lead = expected.length - expected.replace(spacesOnly ? /^ +/ : /^\s+/, "").length;
  const trimmed = expected.replace(spacesOnly ? /^ +| +$/g : /^\s+|\s+$/g, "");
  return { raw: raw + close, expected: trimmed, lead, segs };
}

/** Pieces must land exactly: expected text from the generator, each segment's raw range from the map. */
function checkGenerated(g: Generated, spans: Span[], lang?: string): void {
  if (g.expected === "") {
    expect(spans).toEqual([]);
    return;
  }
  expect(spans).toHaveLength(1);
  const span = spans[0] as Span;
  expect(span.text).toBe(g.expected);
  expect(span.languages).toEqual(lang ? [lang] : undefined);
  for (const s of g.segs) {
    if (s.d === "") continue;
    const a = s.ds - g.lead;
    if (a < 0 || a + s.d.length > span.text.length) continue; // trimmed edge
    expect(span.map.rangeToRaw([a, a + s.d.length])).toEqual([s.rs, s.re]);
  }
}

const JSON_STRINGS = [
  "word",
  "",
  " ",
  "caf\u00e9",
  "😀",
  'a"b',
  "x\\y",
  "l1\nl2",
  "\t",
  "\u0000",
  "\ud800",
  "漢字 é",
  "</p>",
  "&amp;",
];

function randomJson(r: () => number): { raw: string; strings: string[] } {
  const strings: string[] = [];
  const pick = () => {
    const base = JSON_STRINGS[Math.floor(r() * JSON_STRINGS.length)] as string;
    const v = base + (r() < 0.3 ? JSON_STRINGS[Math.floor(r() * JSON_STRINGS.length)] : "");
    strings.push(v);
    return v;
  };
  // Mix JSON.stringify output (short escapes) with forced \uXXXX spellings of the same value.
  const lit = (v: string) => {
    if (r() >= 0.4) return JSON.stringify(v);
    const body = v.replace(/[^\x20-\x7e]|["\\]/g, (c) =>
      Array.from(
        { length: c.length },
        (_, k) => `\\u${c.charCodeAt(k).toString(16).padStart(4, "0")}`,
      ).join(""),
    );
    return `"${body}"`;
  };
  const items: string[] = [];
  const n = 1 + Math.floor(r() * 8);
  for (let i = 0; i < n; i++) items.push(`"k${i}": ${lit(pick())}`);
  return { raw: `{ ${items.join(", ")} }`, strings };
}

describe("XML and JSON offset maps round trip (seeded)", () => {
  it("generic xml, xliff and android extractors recover generated text and ranges", () => {
    const attrs = '<doc xml:lang="en" a=">" b="&gt;"><p c=">">';
    for (let seed = 1; seed <= 500; seed++) {
      const gx = generate(rng(seed), XML_PIECES, attrs, "</p></doc>");
      const gl = generate(
        rng(seed + 1000),
        XLIFF_PIECES,
        '<xliff version="1.2"><file source-language="en" a=">"><body><trans-unit><source>',
        "</source></trans-unit></body></file></xliff>",
      );
      const ga = generate(
        rng(seed + 2000),
        ANDROID_PIECES,
        '<resources><string name="s">',
        "</string></resources>",
        true,
      );
      for (const [ex, g, lang] of [
        [xmlExtractor, gx, "en"],
        [xliffExtractor, gl, "en"],
        [androidStringsExtractor, ga, undefined],
      ] as const) {
        try {
          checkGenerated(g, ex.extract(g.raw).spans, lang);
        } catch (e) {
          throw new Error(`${ex.id} seed ${seed} raw ${JSON.stringify(g.raw)}: ${e}`);
        }
      }
    }
  });

  it("json extractor recovers every string value exactly and round-trips", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const { raw, strings } = randomJson(rng(seed));
      const spans = jsonExtractor.extract(raw).spans;
      try {
        expect(spans.map((s) => s.text)).toEqual(strings.filter((s) => s.trim() !== ""));
        for (const span of spans) {
          checkDecodedRoundTrip(raw, span, (p) => (p.includes("\\") ? JSON.parse(`"${p}"`) : p));
        }
      } catch (e) {
        throw new Error(`json seed ${seed} raw ${JSON.stringify(raw)}: ${e}`);
      }
    }
  });
});

describe("maps built in a pool are the maps built alone (#442)", () => {
  // Literals that merge, an escape (2 raw for 1 decoded), an entity (5 raw for 1), and a gap in the raw text.
  const units = [
    [1, 0, 1],
    [1, 1, 1],
    [1, 2, 2],
    [1, 4, 1],
    [2, 5, 5],
    [1, 12, 1],
    [1, 13, 1],
  ] as const;
  const build = (pool?: SegmentPool, count = units.length) => {
    const b = new OffsetMapBuilder(pool);
    for (const [len, raw, rawLen] of units.slice(0, count)) b.add(len, raw, rawLen);
    return b.build();
  };
  const probe = (m: ReturnType<typeof build>, length: number) => ({
    checkpoints: m.checkpoints,
    raws: Array.from({ length: length + 1 }, (_, i) => m.toRaw(i)),
    ranges: Array.from({ length: length }, (_, i) => m.rangeToRaw([i, i + 1])),
  });
  it("gives the same checkpoints, raw offsets and ranges, over many maps that share a chunk", () => {
    const pool = new SegmentPool();
    const alone = probe(build(), 8);
    const many = Array.from({ length: 2000 }, () => build(pool));
    for (const m of many) expect(probe(m, 8)).toEqual(alone);
  });
  it("a builder that is reset does not change the maps it built before", () => {
    const pool = new SegmentPool();
    const b = new OffsetMapBuilder(pool);
    b.add(3, 10, 3);
    const first = b.build();
    b.reset();
    b.add(2, 50, 4);
    b.add(1, 54, 1);
    const second = b.build();
    expect(first.checkpoints).toEqual([[0, 10]]);
    expect(first.toRaw(1)).toBe(11);
    expect(first.toRaw(3)).toBe(13);
    expect(second.checkpoints).toEqual([
      [0, 50],
      [2, 54],
    ]);
    expect(second.rangeToRaw([0, 3])).toEqual([50, 55]);
  });
  it("a map larger than a chunk gets a chunk of its own", () => {
    const pool = new SegmentPool();
    const b = new OffsetMapBuilder(pool);
    // Every second unit is an escape, so no two merge: 3,000 segments of 4 numbers each.
    for (let i = 0; i < 3_000; i++) b.add(1, i * 3, 2);
    const m = b.build();
    expect(m.checkpoints).toHaveLength(3_000);
    expect(m.toRaw(2_999)).toBe(2_999 * 3);
    expect(build(pool).toRaw(2)).toBe(2);
  });
});
