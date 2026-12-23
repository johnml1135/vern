/**
 * Ordinary long documents the parser gives no cut point in (#616): each is one block of about 120 KB, and every word of
 * it is still read without being asked for.
 */
import { describe, expect, it } from "vitest";
import {
  blockFormatOf,
  fwmdExtractor,
  LIMITS,
  markdownExtractor,
  readBlock,
  scanBlocks,
  stringSource,
  type TextSource,
} from "../src/index.ts";
import { exact, firstDifference, mulberry32, scanString } from "./block-helpers.ts";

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
  // Characters of the new blocks in a document of about 120,000 (the table of #616). The long shapes FieldWorks Markdown
  // gives no cut point in are still read whole.
  it(
    "is a piece of a long list, table or indented text, and the whole of what cannot be cut",
    () => {
      const read: Record<string, number> = {};
      for (const [name, body] of Object.entries({
        "flush-left paragraphs": fill(words, PARA),
        ...CASES,
      })) {
        const fw = readAgain(body, fwmdExtractor);
        expect(fw.blocks, name).toBe(1);
        read[name] = fw.chars;
      }
      expect(read).toEqual({
        "flush-left paragraphs": 37,
        "paragraphs indented 1 space": 11_442,
        "paragraphs indented 3 spaces": 1848,
        "`- ` paragraphs": 2168,
        "`1. ` paragraphs": 2383,
        "a loose list": 1985,
        "list items of two paragraphs": 1494,
        "paragraphs each with a `{.note}` line": 4879,
        "a table of 3,000 rows": 3710,
        "a tight list of 2,000 items": 3217,
        "one line per verse": 120_012,
        "one numbered line per verse": 120_024,
        "a long quote": 120_016,
        "a long `:::` div": 120_031,
      });
    },
    SLOW,
  );
});

const BLANKED_LIST = Array.from({ length: 1800 }, (_, i) => `- zorp blento${i % 97} quix`).join(
  PARA,
);
/** A list too long for one chunk, then a block whose opener is indented, holding text no one is to check. */
const indented = (open: string, close: string): string =>
  `${BLANKED_LIST}\n\n${open}\n\nhidden secret\n\n${close}\n\nvisible after\n`;

describe("a fence or HTML block whose opener is indented 1 to 3 spaces, after a long list", () => {
  it.each(
    Object.entries({
      "a comment": indented(" <!--", "-->"),
      "a comment holding a fence line": indented(" <!--", "```\n\n-->"),
      "a `<pre>`": indented(" <pre>", "</pre>"),
      "a fence": indented(" ```", " ```"),
      "a fence holding a comment opener": indented(" ~~~", "<!--\n\n ~~~"),
      "a fence after lines with no blank": `${fill(words)}\n  \`\`\`\n\nhidden secret\n\n  \`\`\`\n\nvisible after\n`,
      "a comment after lines with no blank": `${fill(words)}\n  <!--\n\nhidden secret\n\n-->\n\nvisible after\n`,
    }),
  )("%s: reads as the whole file does", (_, text) => {
    for (const ex of FORMATS) {
      const { source, outline } = scanString(text, blockFormatOf(ex));
      const spans = outline.blocks.flatMap(
        (_b, i) => readBlock(source, outline, i, { checkAnyway: true })?.spans ?? [],
      );
      const got = { spans, diagnostics: [] };
      const whole = { spans: ex.extract(text).spans, diagnostics: [] };
      expect(firstDifference(exact(whole), exact(got)), ex.id).toBe("");
    }
  });
});

describe("long stretches mixed with fences and HTML blocks, indented or not", () => {
  // Seeded, so a failure names its document. Every piece is too long for one chunk or follows one that is.
  it(
    "read in blocks as the whole file does",
    () => {
      for (let seed = 1; seed <= 24; seed++) {
        const r = mulberry32(seed);
        const pick = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)] as T;
        const run = (line: () => string, between: string) =>
          Array.from({ length: 1200 + Math.floor(r() * 600) }, line).join(between);
        const item = () => `- ${words(Math.floor(r() * 500))}`;
        // Mostly a loose list: the parser lets one be cut only at its end, so the scan passes over it line by line.
        const stretch = () =>
          pick([run(item, PARA), run(item, PARA), run(item, PARA), run(item, "\n")]);
        const raw = () => {
          const [open, close] = pick([
            ["<!--", "-->"],
            ["<pre>", "</pre>"],
            ["```", "```"],
          ] as const);
          const indent = " ".repeat(pick([0, 1, 1, 3]));
          return `${indent}${open}${PARA}hidden ${words(seed)}${PARA}${indent}${close}`;
        };
        const text = `${stretch()}${pick([PARA, "\n"])}${raw()}${PARA}${words(seed)}${PARA}${stretch()}\n\n${raw()}\n\nafter\n`;
        const { source, outline } = scanString(text, blockFormatOf(fwmdExtractor));
        const spans = outline.blocks.flatMap(
          (_b, i) => readBlock(source, outline, i, { checkAnyway: true })?.spans ?? [],
        );
        const whole = { spans: fwmdExtractor.extract(text).spans, diagnostics: [] };
        expect(
          firstDifference(exact(whole), exact({ spans, diagnostics: [] })),
          `seed ${seed}`,
        ).toBe("");
      }
    },
    SLOW,
  );
});

/** The characters a scan reads from its source, as a multiple of the text's length. */
function timesRead(text: string): number {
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
  return read / text.length;
}

describe("the scan of a list with many indented fences or `<` lines", () => {
  it.each(
    Object.entries({
      "a fence in every item": fill((i) => `- ${words(i)}\n\n  \`\`\`\n  code\n  \`\`\``, PARA),
      "a comment in every item": fill((i) => `- ${words(i)}\n\n  <!-- note -->`, PARA),
      "an indented autolink in every item": fill(
        (i) => `- ${words(i)}\n  <http://e.com/${i}>`,
        PARA,
      ),
    }),
  )(
    "%s: reads the text a few times over",
    (_, body) => {
      expect(timesRead(`${body}\n`)).toBeLessThan(8);
    },
    SLOW,
  );
});

describe("the limit's edge", () => {
  // Lines of one paragraph, which nothing divides.
  const verses = (chars: number): string => {
    const items = fill(words).split("\n");
    let text = "";
    for (let i = 0; text.length < chars; i++) text += `${items[i % items.length]}\n`;
    return `${text.slice(0, chars - 1)}\n`;
  };
  it.each([
    ["just under", LIMITS.markdownBlockMaxChars, undefined],
    ["just over", LIMITS.markdownBlockMaxChars + 1, "block"],
  ])("a block %s 128 KB", (_, chars, skipped) => {
    for (const ex of FORMATS) {
      const { source, outline } = scanString(verses(chars), blockFormatOf(ex));
      expect(outline.blocks.map((b) => b.end - b.start)).toEqual([chars]);
      const reading = readBlock(source, outline, 0, { checkAnyway: false });
      expect(reading?.skipped, ex.id).toBe(skipped);
      expect(
        reading?.diagnostics.map((d) => d.code),
        ex.id,
      ).toEqual(skipped ? ["blocks.block-too-long"] : []);
      expect((reading?.spans.length ?? 0) > 0, ex.id).toBe(!skipped);
    }
  });
});

describe("a list, over 128 KB", () => {
  const list = (chars: number): string => {
    let text = "";
    for (let i = 0; text.length < chars; i++) text += `- ${words(i)}\n`;
    return text;
  };
  it("is read in pieces up to the limits `findCuts` is given, and is one block with a notice over them", () => {
    for (const ex of FORMATS) {
      const cut = scanString(list(LIMITS.markdownBlockMaxChars * 2), blockFormatOf(ex)).outline;
      expect(cut.blocks.filter((b) => b.oversize)).toEqual([]);
      expect(Math.max(...cut.blocks.map((b) => b.end - b.start))).toBeLessThan(
        2 * LIMITS.maxPieceChars,
      );
      // Too many characters, or too many lines (very short items), for one step of `findCuts`.
      for (const text of [
        list(LIMITS.markdownCutMaxChars + 1),
        "- zorp\n".repeat(LIMITS.markdownCutMaxLines + 1),
      ]) {
        const whole = scanString(text, blockFormatOf(ex)).outline;
        expect(whole.blocks.map((b) => b.oversize)).toEqual(["block"]);
      }
    }
  });
});
