import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { markdownCuts } from "../src/blocks/scan-markdown.ts";
import {
  blockFormatOf,
  fwmdExtractor,
  LIMITS,
  markdownExtractor,
  plainTextExtractor,
  RANGE_CHARS,
  readBlock,
  usfmExtractor,
} from "../src/index.ts";
import {
  exact,
  firstDifference,
  genDoc,
  measure,
  mulberry32,
  perChar,
  readByBlocks,
  scanString,
  spySource,
} from "./block-helpers.ts";

const BOM = "\uFEFF";
/** The whole-file readers are slow on large texts; these tests read each text twice. */
const SLOW = 120_000;

/** Whole-file reading and reading by blocks must give the same spans, offsets, languages and diagnostics. */
function expectSame(text: string, ex: typeof markdownExtractor, label: string): void {
  const whole = exact(ex.extract(text));
  const blocks = exact(readByBlocks(text, blockFormatOf(ex)));
  const d = firstDifference(whole, blocks);
  if (d !== "") throw new Error(`${label}: ${ex.id} reads differently by blocks at ${d}`);
}

describe("reading by blocks equals reading the whole file", () => {
  const kinds = [
    ["markdown", markdownExtractor, false],
    ["fwmd", fwmdExtractor, true],
    ["plain", plainTextExtractor, false],
  ] as const;

  it.each(kinds)(
    "%s: 100 seeded random documents of a few KB",
    (_n, ex, fwmd) => {
      for (let seed = 1; seed <= 100; seed++)
        expectSame(genDoc(mulberry32(seed), { fwmd, chars: 2500 }), ex, `seed ${seed}`);
    },
    SLOW,
  );

  it.each(kinds)(
    "%s: 6 seeded random documents of several chunks (60 KB)",
    (_n, ex, fwmd) => {
      // Larger than a chunk (16 KB), so the scan holds blocks back and scans them again with the next chunk.
      for (let seed = 5000; seed < 5006; seed++)
        expectSame(genDoc(mulberry32(seed), { fwmd, chars: 60_000 }), ex, `seed ${seed}`);
    },
    SLOW,
  );

  /** Markdown files of this repository: real text with fences, tables, lists, links and definitions. */
  function repoMarkdown(): { path: string; text: string }[] {
    const root = join(import.meta.dirname, "..", "..", "..");
    const found: { path: string; text: string }[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name.startsWith(".")) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith(".md"))
          found.push({ path: relative(root, p), text: readFileSync(p, "utf8") });
      }
    };
    walk(join(root, "docs"));
    walk(join(root, "packages", "extract"));
    return found;
  }

  it(
    "reads every Markdown file of docs/ as the whole file does, as Markdown and as fwmd",
    () => {
      const files = repoMarkdown();
      expect(files.length).toBeGreaterThan(20);
      for (const f of files) {
        expectSame(f.text, markdownExtractor, f.path);
        expectSame(f.text, fwmdExtractor, f.path);
      }
    },
    SLOW,
  );

  it("keeps the byte order mark, CRLF line ends, front matter, ::: languages and definitions right", () => {
    const body = [
      "---",
      "fwmd: 1",
      "vernacular: tam",
      "analysis: en",
      "---",
      "",
      "Zorp [blento]{.v} quix [ref].",
      "",
      "::: {lang=abc}",
      "Glarn in the div [tako][ref].",
      "",
      "::: {lang=xyz}",
      "Nested mivu.",
      ":::",
      "",
      "Back in abc.",
      ":::",
      "",
      "Outside again.",
      "",
      "```{.gloss}",
      "\\tx-qq sene roka",
      "\\gl gloss",
      "```",
      "",
      "[ref]: http://example.com",
      "",
    ];
    for (const eol of ["\n", "\r\n"])
      for (const bom of ["", BOM]) {
        const text = bom + body.join(eol);
        expectSame(text, fwmdExtractor, `fwmd eol ${JSON.stringify(eol)} bom ${bom !== ""}`);
        expectSame(
          text,
          markdownExtractor,
          `markdown eol ${JSON.stringify(eol)} bom ${bom !== ""}`,
        );
        expectSame(text, plainTextExtractor, `plain eol ${JSON.stringify(eol)} bom ${bom !== ""}`);
      }
  });

  it("puts a definition before the block that uses it, and no span points into it", () => {
    const text =
      "First [ref] and [other][REF].\n\nA fence follows:\n\n```\n[ref]: nothing\n```\n\n[ref]: http://x\n";
    const { outline } = scanString(text, blockFormatOf(markdownExtractor));
    const used = outline.blocks.filter((b) => b.definitions.length > 0);
    expect(used.length).toBeGreaterThan(0);
    expect(used.every((b) => b.definitions.join() === "REF")).toBe(true);
    const r = readByBlocks(text, blockFormatOf(markdownExtractor));
    for (const s of r.spans) {
      expect(s.raw[0]).toBeGreaterThanOrEqual(0);
      expect(s.raw[1]).toBeLessThanOrEqual(text.length);
      expect(text.slice(...s.raw).replace(/\s+/g, " ")).toContain(s.text.split(" ")[0] as string);
    }
    expectSame(text, markdownExtractor, "definition");
  });

  it("USFM is cut at paragraph, chapter, and book markers (never \\tr or \\v) with book/chapter/verse context", () => {
    const text =
      "\\id GEN\n\\c 1\n\\p\n\\v 1 Zorp blento.\n\\v 2 Quix glarn.\n\\tr \\th1 Head \\tc1 Cell\n\\q1 Poem line\\f + \\ft note\\f*\n\\c 2\n\\p\n\\v 1 Next chapter.\n";
    const { outline } = scanString(text, blockFormatOf(usfmExtractor));
    // Cuts: \id GEN | \c 1 | \p (\v 1, \v 2, \tr stay in this block!) | \q1 | \c 2 | \p
    expect(outline.blocks.length).toBeGreaterThanOrEqual(6);
    expect(outline.blocks.map((b) => text.slice(b.start, b.start + 3))).toEqual([
      "\\id",
      "\\c ",
      "\\p\n",
      "\\q1",
      "\\c ",
      "\\p\n",
    ]);
    // Never cuts at \v or \tr:
    for (const b of outline.blocks) {
      expect(text.slice(b.start, b.start + 2)).not.toBe("\\v");
      expect(text.slice(b.start, b.start + 3)).not.toBe("\\tr");
    }
    // Book, chapter, and verse context flow forward:
    expect(outline.blocks[0]?.usfmContext).toEqual({ book: "GEN" });
    expect(outline.blocks[1]?.usfmContext).toEqual({ book: "GEN", chapter: "1" });
    expect(outline.blocks[2]?.usfmContext).toEqual({ book: "GEN", chapter: "1" });
    expect(outline.blocks[3]?.usfmContext).toEqual({ book: "GEN", chapter: "1", verse: "2" });
    expect(outline.blocks[4]?.usfmContext).toEqual({ book: "GEN", chapter: "2" });
    expect(outline.blocks[5]?.usfmContext).toEqual({ book: "GEN", chapter: "2" });
    // Block-by-block reading equals whole-file extraction:
    expect(exact(readByBlocks(text, blockFormatOf(usfmExtractor)))).toEqual(
      exact(usfmExtractor.extract(text)),
    );
  });
});

describe("fwmd HTML blocks across ::: closers (#725) and list-ending ::: / {...} lines (#665)", () => {
  const pad = "Zorp blento.\n\n".repeat(1400); // > 16 KB chunk boundary
  const longList = "- item zorp blento\n".repeat(1800); // forces uncuttableEnd

  it.each([
    ["#725 div closer ends <div before unclosed <pre", "::: {lang=ab}\n<div\n:::\n<pre\n\nword"],
    ["#665-1 {.note} under list before comment", "- a\n{.note}\n  <!-- x\n\nb\n-->\nc"],
    ["#665-2 ::: {.v} under list before comment", "- a\n::: {.v}\n  <!--\n\nb\n-->\n:::\nc"],
    ["#665-3 {.x} under list before <pre", "- a\n{.x}\n  <pre\n\nb\n\n</pre>\nc"],
  ])("%s (fwmd and plain markdown)", (label, text) => {
    expectSame(text, fwmdExtractor, label);
    expectSame(text, markdownExtractor, label);
  });

  it("handles nested, spaced, indented, and fenced ::: lines and type 1-7 HTML blocks", () => {
    const cases: [string, string][] = [
      ["type-1 <pre closed by :::", "::: {lang=ab}\n<pre\n:::\n<script\n\nword"],
      ["type-2 <!-- closed by :::", "::: {lang=ab}\n<!--\n:::\n<pre\n\nword"],
      ["no open div before :::", "<div\n:::\n<pre\n\nword"],
      [
        "outer 3-colon + inner 4-colon closed by 3-colon",
        "::: {lang=ab}\n:::: {lang=cd}\n<div\n:::\n<pre\n\nword",
      ],
      ["4-colon div not closed by 3-colon", ":::: {lang=ab}\n<div\n:::\n<pre\n\nword"],
      ["closer with leading and trailing spaces", "::: {lang=ab}\n<div\n  :::  \t\n<pre\n\nword"],
      [
        "closer with trailing attr is not a closer",
        "::: {lang=ab}\n<div\n::: {lang=cd}\n<pre\n\nword",
      ],
      ["4-space indented ::: is not a closer", "::: {lang=ab}\n<div\n    :::\n<pre\n\nword"],
      [
        "::: inside a code fence does not end fence or div",
        "::: {lang=ab}\n```\n:::\n<pre\n\nword\n```\n:::",
      ],
      ["closer terminates unclosed fence before <pre", "::: {lang=ab}\n```\n:::\n<pre\n\nword"],
      [
        "closer ends list inside div before comment",
        "::: {lang=ab}\n- a\n:::\n  <!--\n\nb\n-->\nc",
      ],
      ["closer ends list inside div before <pre", "::: {lang=ab}\n- a\n:::\n  <pre\n\nb\n"],
      ["invalid attr line keeps list open", "- a\n{not valid}\n  <!-- x\n\nb\n-->\nc"],
      ["empty braces keep list open", "- a\n{}\n  <!-- x\n\nb\n-->\nc"],
      ["1-space attr breaks 2-space list item", "- a\n {.note}\n  <!-- x\n\nb\n-->\nc"],
      ["2-space attr stays inside 2-space list item", "- a\n  {.note}\n  <!-- x\n\nb\n-->\nc"],
      ["stacked attr lines break list", "- a\n{.x}\n{.y}\n  <!--\n\nb\n-->\nc"],
      ["nested list attr breaks outer item", "- a\n  - b\n{.note}\n  <!-- x\n\nb\n-->\nc"],
      ["div class-word syntax breaks list", "- a\n::: v\n  <!--\n\nb\n-->\n:::\nc"],
      ["#665-1 inside div", "::: {lang=ab}\n- a\n{.note}\n  <!-- x\n\nb\n-->\nc\n:::"],
      ["#665-2 multi-paragraph comment", "- a\n::: {.v}\n  <!--\n\nword\n\nmore\n-->\n:::\nc"],
      [
        "ordered list with 3-space indented comment after attr",
        "1. a\n{.note}\n   <!-- x\n\nb\n-->\nc",
      ],
      ["refdef then attr then custom tag", "[ref]: http://x\n{.note}\n  <custom>\n\nb\n"],
    ];
    for (const [label, text] of cases) {
      expectSame(text, fwmdExtractor, label);
      expectSame(text, markdownExtractor, label);
    }
  });

  it(
    "handles chunk boundaries, htmlEnd, fenceEnd, and uncuttableEnd",
    () => {
      const cases: [string, string][] = [
        ["#725 cross-chunk div opener", `::: {lang=ab}\n\n${pad}<div\n:::\n<pre\n\nword`],
        [
          "#725 htmlEnd stops at ::: before <pre",
          `::: {lang=ab}\n<div\n${"line\n".repeat(4000)}:::\n<pre\n\nword\n\nmore`,
        ],
        [
          "#725 htmlEnd cross-chunk div opener",
          `::: {lang=ab}\n\n${pad}<div\n${"line\n".repeat(4000)}:::\n<pre\n\nword\n\nmore`,
        ],
        [
          "#725 htmlEnd stops at ::: before prose",
          `::: {lang=ab}\n<div\n${"line\n".repeat(4000)}:::\n\nprose\n\nmore`,
        ],
        [
          "#725 htmlEnd on <pre stops at :::",
          `::: {lang=ab}\n<pre\n${"line\n".repeat(4000)}:::\n<pre\n\nword\n\nmore`,
        ],
        [
          "#725 fenceEnd stops at ::: before <pre",
          `::: {lang=ab}\n\`\`\`\n${"line\n".repeat(4000)}:::\n<pre\n\nword\n\nmore`,
        ],
        [
          "#725 long html after closer in same chunk as div",
          `::: {lang=ab}\n<div\n:::\n<pre\n\n${"word\n\n".repeat(3000)}`,
        ],
        [
          "#725 long list inside div then <div ::: <pre",
          `::: {lang=ab}\n${longList}<div\n:::\n<pre\n\nword\n\nmore`,
        ],
        ["#665-1 after chunk pad", `${pad}- a\n{.note}\n  <!-- x\n\nb\n-->\nc`],
        ["#665-2 after chunk pad", `${pad}- a\n::: {.v}\n  <!--\n\nb\n-->\n:::\nc`],
        ["#665-3 after chunk pad", `${pad}- a\n{.x}\n  <pre\n\nb\n\n</pre>\nc`],
        [
          "#665-1 after long list (uncuttableEnd)",
          `${longList}- a\n{.note}\n  <!-- x\n\nb\n-->\nc\n\n${"word.\n\n".repeat(100)}`,
        ],
        [
          "#665-2 after long list (uncuttableEnd)",
          `${longList}- a\n::: {.v}\n  <!--\n\nb\n-->\n:::\nc\n\n${"word.\n\n".repeat(100)}`,
        ],
        [
          "#665-3 after long list (uncuttableEnd)",
          `${longList}- a\n{.x}\n  <pre\n\nb\n\n</pre>\nc\n\n${"word.\n\n".repeat(100)}`,
        ],
      ];
      for (const [label, text] of cases) {
        expectSame(text, fwmdExtractor, label);
      }
    },
    SLOW,
  );

  it(
    "keeps an open div when div_open itself enters uncuttableEnd (PR #730 P1)",
    () => {
      const blanks = "\n".repeat(33_000);
      const cases: [string, string][] = [
        [
          "div_open + 33KB blanks + <div ::: <pre",
          `::: {lang=ab}\n${blanks}<div\n:::\n<pre\n\nword\n\nmore`,
        ],
        [
          "div_open + 33KB blanks + list + <div ::: <pre",
          `::: {lang=ab}\n${blanks}- item\n<div\n:::\n<pre\n\nword\n\nmore`,
        ],
        [
          "div_open + 33KB blanks + long <div ::: <pre",
          `::: {lang=ab}\n${blanks}<div\n${"line\n".repeat(4000)}:::\n<pre\n\nword\n\nmore`,
        ],
        [
          "div_open + 33KB blanks + long list + prose + <div ::: <pre",
          `::: {lang=ab}\n${blanks}${"- a\n".repeat(5000)}\nprose\n\n<div\n:::\n<pre\n\nword\n\nmore`,
        ],
      ];
      for (const [label, text] of cases) {
        expectSame(text, fwmdExtractor, label);
      }
    },
    SLOW,
  );

  it(
    "keeps reads and step sizes bounded when advancing open divs across a long blockquote (PR #730 P2)",
    () => {
      const stepChars = LIMITS.chunkChars * LIMITS.maxChunkGrowth + 2 * RANGE_CHARS;
      const longLine = "x".repeat(100_001);
      const withLongLine = `${"> a\n".repeat(9_000)}::: {lang=ef}\n${"> a\n".repeat(125_000)}${longLine}\n<div\n:::\nword`;
      const spy = spySource(withLongLine);
      const { result, stats } = measure(markdownCuts(spy.source, true, undefined), spy);
      expect(result).toBeDefined();
      // Only the single 100 KB line itself may exceed a range read; advanceOpenDivsSteps never reads [sound, n) whole.
      expect(spy.sizes.filter((n) => n > RANGE_CHARS + 1024)).toEqual([longLine.length + 1]);
      expect(stats.maxStepMs).toBeLessThan(250);

      // Without a long line, every read and every step stays strictly bounded, and equivalence holds.
      const withoutLongLine = `${"> a\n".repeat(9_000)}::: {lang=ef}\n${"> a\n".repeat(20_000)}\n<div\n:::\n<pre\n\nword\n\nmore`;
      const spy2 = spySource(withoutLongLine);
      const m2 = measure(markdownCuts(spy2.source, true, undefined), spy2);
      expect(m2.result).toBeDefined();
      expect(spy2.longest).toBeLessThanOrEqual(RANGE_CHARS + 1024);
      expect(m2.stats.maxStepChars).toBeLessThanOrEqual(stepChars);
      expect(m2.stats.maxStepMs).toBeLessThan(250);
      expectSame(withoutLongLine, fwmdExtractor, "P2 long blockquote after :::");
    },
    SLOW,
  );

  it(
    "fwmd: 100 seeded random documents mixing ::: divs, {...} attr lines, lists, and raw HTML",
    () => {
      const pick = <T>(r: () => number, xs: readonly T[]): T =>
        xs[Math.floor(r() * xs.length)] as T;
      const pieces = [
        "- item zorp",
        "  - sub blento",
        "1. ord quix",
        "{.note}",
        " {.x}",
        "  {.y}",
        "{not valid}",
        "::: {lang=ab}",
        ":::: {lang=cd}",
        "::: v",
        ":::",
        "::::",
        "  :::",
        "<div",
        "  <div",
        "<pre",
        "  <pre",
        "</pre>",
        "<!-- x",
        "  <!-- x",
        "-->",
        "<script",
        "</script>",
        "```",
        "word",
        "",
      ] as const;
      for (let seed = 1; seed <= 100; seed++) {
        const r = mulberry32(seed + 90_000);
        const lines = Array.from({ length: 40 }, () => pick(r, pieces));
        expectSame(lines.join("\n"), fwmdExtractor, `html-div-attr seed ${seed}`);
      }
    },
    SLOW,
  );
});

describe("a long block", () => {
  const word = (i: number) => `w${(i * 7919) % 1000}x`;

  it("plain: a 400 KB paragraph is cut at spaces; the words and their offsets are the whole file's", () => {
    const text = Array.from({ length: 6000 }, (_, i) =>
      Array.from({ length: 10 }, (_, k) => word(i * 10 + k)).join(" "),
    ).join("\n");
    const { outline } = scanString(text, { kind: "plain" });
    expect(outline.blocks.length).toBeGreaterThan(10);
    // A piece is a few KB, never the whole paragraph.
    expect(Math.max(...outline.blocks.map((b) => b.end - b.start))).toBeLessThan(40_000);
    const whole = plainTextExtractor.extract(text);
    const blocks = readByBlocks(text, { kind: "plain" });
    expect(blocks.spans.length).toBeGreaterThan(whole.spans.length);
    expect(perChar(blocks)).toEqual(perChar(whole));
  });

  it(
    "markdown: a paragraph or quote is one block, a list or table is pieces, and each reads as the whole file",
    () => {
      for (const make of [
        (i: number) =>
          `${word(i)} ${word(i + 1)} *${word(i + 2)}* and [${word(i + 3)}](u) ${word(i + 4)}`,
        (i: number) => `- ${word(i)} ${word(i + 1)} *${word(i + 2)}*`,
        (i: number) => `> ${word(i)} ${word(i + 1)} *${word(i + 2)}*`,
        (i: number) => `| ${word(i)} | ${word(i + 1)} |`,
      ]) {
        const cut = /^[-|]/.test(make(0));
        const lines = Array.from({ length: 16_000 }, (_, i) => make(i)).join("\n");
        const text = `${lines.startsWith("|") ? "| a | b |\n| - | - |\n" : ""}${lines}\n\nAfter.\n`;
        const { source, outline } = scanString(text, { kind: "markdown" });
        expect(outline.blocks[0]?.oversize).toBe(cut ? undefined : "block");
        expect(outline.blocks.length > 10).toBe(cut);
        const spans = outline.blocks.flatMap(
          (_, i) => readBlock(source, outline, i, { checkAnyway: true })?.spans ?? [],
        );
        expect(exact({ spans, diagnostics: [] })).toEqual(exact(markdownExtractor.extract(text)));
      }
    },
    SLOW,
  );
});
