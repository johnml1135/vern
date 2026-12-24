/**
 * A minority script's font may use any private-use letter. FWMD's parser once used U+E000 as its own stand-in, so a word
 * holding it was split (#701). Every one of them is read here, in one document.
 */
import { describe, expect, it } from "vitest";
import { fwmdExtractor } from "../src/index.ts";

const FIRST = 0xe000;
const LAST = 0xf8ff;

describe("private-use letters in FWMD (#701)", () => {
  // The `\{` is what the parser keeps a stand-in for, so each form also stands after one.
  for (const [form, write] of [
    ["plain text", (w: string) => w],
    ["bold", (w: string) => `**${w}**`],
    ["a span with attributes", (w: string) => `[${w}]{lang=fr}`],
    ["text before an attribute block", (w: string) => `**x** ${w}{.v}`],
    ["text after an escaped brace", (w: string) => `\\{ ${w}`],
  ] as const) {
    it(`keeps every one whole and in place in ${form}`, () => {
      const words = Array.from(
        { length: LAST - FIRST + 1 },
        (_, i) => `a${String.fromCharCode(FIRST + i)}b`,
      );
      const text = words.map((w) => `${write(w)}\n`).join("\n");
      const found = new Set<number>();
      for (const span of fwmdExtractor.extract(text).spans)
        for (const m of span.text.matchAll(/a[\ue000-\uf8ff]b/g)) {
          const at = span.map.toRaw(m.index);
          expect([0, 1, 2].map((i) => span.map.toRaw(m.index + i))).toEqual([at, at + 1, at + 2]);
          expect(text.slice(at, at + 3)).toBe(m[0]);
          found.add(at);
        }
      expect(found.size).toBe(words.length);
    });
  }
});
