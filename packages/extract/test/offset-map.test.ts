import { decodeNamedCharacterReference } from "decode-named-character-reference";
import { describe, expect, it } from "vitest";
import type { Span } from "../src/index.ts";
import {
  fwmdExtractor,
  markdownExtractor,
  OffsetMapBuilder,
  plainTextExtractor,
  usfmExtractor,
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
        for (const span of ex.extract(raw)) {
          try {
            checkRoundTrip(raw, span);
          } catch (e) {
            throw new Error(`${ex.id} seed ${seed} raw ${JSON.stringify(raw)}: ${e}`);
          }
        }
      }
    }
  });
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
      for (const span of usfmExtractor.extract(raw)) {
        try {
          checkRoundTrip(raw, span);
        } catch (e) {
          throw new Error(`usfm seed ${seed} raw ${JSON.stringify(raw)}: ${e}`);
        }
      }
    }
  });
});
