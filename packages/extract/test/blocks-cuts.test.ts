/**
 * Long lists, tables and indented text read in pieces where FieldWorks Markdown's `findCuts` says (#616): the pieces read
 * as the whole file does, and a scan that searches again only around an edit answers as a fresh one does.
 */
import { describe, expect, it } from "vitest";
import { scanBlocks } from "../src/blocks/scan.ts";
import {
  type BlockOutline,
  blockFormatOf,
  fwmdExtractor,
  markdownExtractor,
  readBlock,
  stringSource,
} from "../src/index.ts";
import { exact, firstDifference, mulberry32, runSync, scanString } from "./block-helpers.ts";

const SLOW = process.env.VERN_CUT_SEEDS ? 0 : 120_000;
/** A larger run by hand: `VERN_CUT_SEEDS=500 VERN_CUT_EDITS=60 npx vitest run blocks-cuts`. */
const SEEDS = Number(process.env.VERN_CUT_SEEDS ?? 8);
const EDITS = Number(process.env.VERN_CUT_EDITS ?? 12);
const FIRST = Number(process.env.VERN_CUT_FIRST ?? 1);

type Rng = () => number;
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
const many = (r: Rng, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));

const WORDS = ["zorp", "blento", "quix", "glarn", "mivu", "tako", "sene", "roka"] as const;
function words(r: Rng, fwmd: boolean): string {
  const out: string[] = [];
  for (let i = many(r, 1, 7); i > 0; i--) {
    const w = pick(r, WORDS);
    const k = r();
    if (k < 0.03) out.push(`[${w}][ref]`);
    else if (k < 0.05) out.push(`${w}[^n]`);
    else if (k < 0.07) out.push(`\`${w}\``);
    else if (fwmd && k < 0.1) out.push(`[${w}]{lang=abc}`);
    else out.push(w);
  }
  return out.join(" ");
}

const some = (n: number, line: (i: number) => string, between = "\n"): string =>
  Array.from({ length: n }, (_, i) => line(i)).join(between);

/** One stretch: mostly long ones, which only `findCuts` can cut. */
function stretch(r: Rng, fwmd: boolean): string {
  const n = many(r, 100, 500);
  const w = () => words(r, fwmd);
  const marker = pick(r, ["-", "*", "+", "1.", "2)"]);
  const item = () => {
    const k = r();
    if (k < 0.08) return `${marker} ${w()}\n  ${w()}`;
    if (k < 0.12) return `${marker} ${w()}\n  - ${w()}\n  - ${w()}`;
    if (k < 0.14) return `${marker} ${w()}\n\n  ${w()}`;
    if (k < 0.15) return `${marker} ${w()}\n\n  \`\`\`\n  ${w()}\n\n  \`\`\``;
    return `${marker} ${w()}`;
  };
  return pick(r, [
    () => some(n, item),
    () => some(n, item, "\n\n"),
    () => `| a | b |\n|---|:-:|\n${some(n, () => `| ${w()} | ${w()} |`)}`,
    () => some(n, () => `${pick(r, [" ", "  ", "   "])}${w()}`, "\n\n"),
    () => some(n / 2, () => (fwmd ? `${w()}\n{.note}` : w()), "\n\n"),
    () => {
      const indent = " ".repeat(pick(r, [0, 1, 3]));
      const [open, close] = pick(r, [
        ["<!--", "-->"],
        ["<pre>", "</pre>"],
        ["```", "```"],
        ["~~~", "~~~"],
      ] as const);
      return `${indent}${open}\n\nhidden ${w()}\n\n${indent}${close}`;
    },
    () => `::: {lang=${pick(r, ["abc", "xyz"])}}\n\n${some(n / 3, item, "\n\n")}\n\n:::`,
    () => `::: {lang=seh}\n\n${some(n / 3, () => w(), "\n\n")}\n\n:::`,
    () => `[ref]: http://example.com/${pick(r, WORDS)}`,
    () => `[^n]: ${w()}\n\n    ${w()}`,
    () => `# ${w()}`,
    () => some(many(r, 1, 30), w),
  ])();
}

function cutDoc(r: Rng, fwmd: boolean): string {
  const head = fwmd && r() < 0.5 ? "---\nfwmd: 1\nvernacular: tam\n---\n\n" : "";
  let text = head + some(many(r, 3, 7), () => stretch(r, fwmd), pick(r, ["\n\n", "\n\n", "\n"]));
  if (r() < 0.5) text += "\n";
  if (r() < 0.2) text = text.replace(/\n/g, "\r\n");
  if (r() < 0.1) text = `\uFEFF${text}`;
  return text;
}

const TYPED = [
  "a",
  "b",
  " ",
  " ",
  "\n",
  "\n\n",
  "- ",
  "  ",
  "| x |",
  "```",
  "~~~",
  "<!--",
  "-->",
  ":::",
  "\n:::\n",
  "::: {lang=abc}\n",
  "{.note}",
  "\n{.x}\n",
  "[ref]: u\n",
  "[^n]: x\n",
  "> ",
  "# ",
  "---",
  "|",
  "`",
  "[",
] as const;

/** One random edit: typed text, a deletion, or a line copied elsewhere. */
function edit(r: Rng, text: string): string {
  const at = Math.floor(r() * (text.length + 1));
  const k = r();
  if (k < 0.55) return text.slice(0, at) + pick(r, TYPED) + text.slice(at);
  if (k < 0.8) return text.slice(0, at) + text.slice(at + many(r, 1, k < 0.75 ? 3 : 2000));
  // A whole line removed or written twice: what takes an attribute line, a fence or a delimiter row away again.
  const from = text.lastIndexOf("\n", at - 1) + 1;
  const end = text.indexOf("\n", at);
  const to = end < 0 ? text.length : end + 1;
  if (k < 0.93) return text.slice(0, from) + text.slice(to);
  return text.slice(0, to) + text.slice(from, to) + text.slice(to);
}

const shape = (o: BlockOutline) =>
  o.blocks.map((b) => [
    b.start,
    b.end,
    b.key,
    b.oversize,
    b.shape,
    b.openDivs,
    b.inside,
    b.definitions,
  ]);

const FORMATS = [
  ["fwmd", fwmdExtractor, true],
  ["markdown", markdownExtractor, false],
] as const;

describe("long lists, tables and indented text read in pieces", () => {
  it.each(FORMATS)(
    "%s: seeded documents read as the whole file does",
    (_name, ex, fwmd) => {
      let pieces = 0;
      for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
        const text = cutDoc(mulberry32(seed), fwmd);
        const { source, outline } = scanString(text, blockFormatOf(ex));
        pieces += outline.blocks.filter((b) => b.inside).length;
        const readings = outline.blocks.map((_b, i) =>
          readBlock(source, outline, i, { checkAnyway: true }),
        );
        const got = {
          spans: readings.flatMap((x) => x?.spans ?? []),
          diagnostics: readings.flatMap((x) => x?.diagnostics ?? []),
        };
        expect(firstDifference(exact(ex.extract(text)), exact(got)), `seed ${seed}`).toBe("");
      }
      // The test is of pieces that start inside a list or table.
      expect(pieces).toBeGreaterThan(SEEDS);
    },
    SLOW,
  );

  it.each(FORMATS)(
    "%s: after seeded edits, the same blocks as a fresh scan",
    (_name, ex, fwmd) => {
      const format = blockFormatOf(ex);
      for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
        const r = mulberry32(seed * 7919);
        let text = cutDoc(mulberry32(seed), fwmd);
        let previous = scanString(text, format).outline;
        for (let n = 0; n < EDITS; n++) {
          text = edit(r, text);
          const again = runSync(scanBlocks(stringSource(text), format, { previous }));
          const fresh = scanString(text, format).outline;
          expect(shape(again as BlockOutline), `seed ${seed} edit ${n}`).toEqual(shape(fresh));
          previous = again as BlockOutline;
        }
      }
    },
    SLOW,
  );
});
