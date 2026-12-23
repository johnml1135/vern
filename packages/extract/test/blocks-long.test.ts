/**
 * Ordinary long documents the parser gives no cut point in (#616): each is one block of about 120 KB, and every word of
 * it is still read without being asked for.
 */
import { describe, expect, it } from "vitest";
import {
  blockFormatOf,
  fwmdExtractor,
  markdownExtractor,
  readBlock,
  scanBlocks,
  stringSource,
  type TextSource,
} from "../src/index.ts";
import { exact, firstDifference, scanString } from "./block-helpers.ts";

const SLOW = 60_000;
const SIZE = 120_000;

/** Lines made by `line` until there are SIZE characters of them, joined by `between`. */
function fill(line: (i: number) => string, between = "\n"): string {
  const out: string[] = [];
  for (let i = 0, n = 0; n < SIZE; i++) {
    const made = line(i);
    out.push(made);
    n += made.length + between.length;
  }
  return out.join(between);
}
const words = (i: number): string =>
  `kitabu${i % 97} changu${i % 89} nyumba${i % 83} mtoto${i % 79}`;
const PARA = "\n\n";

const CASES: Record<string, string> = {
  "paragraphs indented 1 space": fill((i) => ` ${words(i)}`, PARA),
  "paragraphs indented 3 spaces": fill((i) => `   ${words(i)}`, PARA),
  "`- ` paragraphs": fill((i) => `- ${words(i)}`, PARA),
  "`1. ` paragraphs": fill((i) => `1. ${words(i)}`, PARA),
  "a loose list": fill((i) => `* ${words(i)}`, PARA),
  "list items of two paragraphs": fill((i) => `- ${words(i)}\n\n  ${words(i + 1)}`, PARA),
  "paragraphs each with a `{.note}` line": fill((i) => `${words(i)}\n{.note}`, PARA),
  "a table of 3,000 rows": `| a | b |\n|---|---|\n${Array.from({ length: 3000 }, (_, i) => `| ${words(i)} | x${i % 7} |`).join("\n")}`,
  "a tight list of 2,000 items": Array.from({ length: 2000 }, (_, i) => `- ${words(i)}`).join("\n"),
  "one line per verse": fill(words),
  "one numbered line per verse": fill((i) => `${i + 1} ${words(i)}`),
  "a long quote": fill((i) => `> ${words(i)}`),
  "a long `:::` div": `::: {lang=seh}\n${fill(words)}\n:::`,
};

const FORMATS = [fwmdExtractor, markdownExtractor];

describe("a long document with nowhere to cut is still read (#616)", () => {
  it.each(Object.entries(CASES))(
    "%s: every word, without being asked",
    (_, body) => {
      for (const ex of FORMATS) {
        const text = `${body}\n`;
        const { source, outline } = scanString(text, blockFormatOf(ex));
        const readings = outline.blocks.map((_b, i) =>
          readBlock(source, outline, i, { checkAnyway: false }),
        );
        expect(outline.blocks.filter((b) => b.oversize).length, ex.id).toBe(0);
        const read = { spans: readings.flatMap((r) => r?.spans ?? []), diagnostics: [] };
        const whole = { spans: ex.extract(text).spans, diagnostics: [] };
        expect(read.spans.length, ex.id).toBeGreaterThan(0);
        expect(firstDifference(exact(whole), exact(read)), ex.id).toBe("");
      }
    },
    SLOW,
  );
});

describe("the scan of a document with nowhere to cut", () => {
  it.each(Object.entries(CASES))(
    "%s: reads the text a few times over, not once per line or item",
    (_, body) => {
      const text = `${body}\n`;
      const inner = stringSource(text);
      let read = 0;
      const source: TextSource = {
        ...inner,
        text: (from, to) => {
          const made = inner.text(from, to);
          read += made.length;
          return made;
        },
      };
      for (const _step of scanBlocks(source, blockFormatOf(fwmdExtractor)));
      expect(read).toBeLessThan(8 * text.length);
    },
    SLOW,
  );
});

/** The characters of the blocks that are new after one keystroke: what is read and checked again. */
function readAgain(body: string, ex: (typeof FORMATS)[number]) {
  const text = `${body}\n`;
  const at = text.indexOf("changu", text.length >> 1) + 3;
  const format = blockFormatOf(ex);
  const before = new Set(scanString(text, format).outline.blocks.map((b) => b.key));
  const { outline } = scanString(`${text.slice(0, at)}a${text.slice(at)}`, format);
  const changed = outline.blocks.filter((b) => !before.has(b.key));
  return { blocks: changed.length, chars: changed.reduce((n, b) => n + b.end - b.start, 0) };
}

describe("what one keystroke in the middle reads again", () => {
  // Where FieldWorks Markdown allows no cut this is the whole run: recorded, not limited, until it allows more.
  it(
    "is one block, and a small one between flush-left paragraphs",
    () => {
      const table: Record<string, unknown> = {};
      for (const [name, body] of Object.entries({
        "flush-left paragraphs": fill(words, PARA),
        ...CASES,
      })) {
        const fw = readAgain(body, fwmdExtractor);
        expect(fw.blocks, name).toBe(1);
        table[name] = { document: body.length + 1, "read again": fw.chars };
      }
      expect(
        (table["flush-left paragraphs"] as { "read again": number })["read again"],
      ).toBeLessThan(32 * 1024);
      console.table(table);
    },
    SLOW,
  );
});
