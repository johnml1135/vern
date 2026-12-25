/**
 * Fast-skip soundness and call-count tests for `runCuts` when `old.cuts.length === 0` (#662).
 */
import { describe, expect, it, vi } from "vitest";
import { blockFormatOf, fwmdExtractor, markdownExtractor } from "../src/index.ts";
import {
  exact,
  firstDifference,
  mulberry32,
  readByBlocks,
  runSync,
  scanString,
} from "./block-helpers.ts";

const findCutsCalls = { count: 0 };

vi.mock("../vendor/markdown-it-fwmd/runs.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../vendor/markdown-it-fwmd/runs.js")>();
  return {
    ...actual,
    findCuts: (...args: Parameters<typeof actual.findCuts>) => {
      findCutsCalls.count++;
      return actual.findCuts(...args);
    },
  };
});

const { runCuts } = await import("../src/blocks/cut-run.ts");
const { findCuts: realFindCuts } = await import("../vendor/markdown-it-fwmd/runs.js");

const words = (i: number): string =>
  `kitabu${i % 97} changu${i % 89} nyumba${i % 83} mtoto${i % 79}`;

function fill(line: (i: number) => string, size: number, between = "\n"): string {
  const out: string[] = [];
  for (let i = 0, n = 0; n < size; i++) {
    const made = line(i);
    out.push(made);
    n += made.length + between.length;
  }
  return out.join(between);
}

function editAt(text: string, at: number, del: number, ins: string): string {
  return `${text.slice(0, at)}${ins}${text.slice(at + del)}`;
}

function expectIncrementalMatchesFresh(
  oldText: string,
  newText: string,
  fwmd: boolean,
  label: string,
  divs: readonly { fence: number; lang?: string }[] = [],
  start = 0,
  bodyStart = 0,
): { calls: number; cutsLen: number } {
  const context = { fwmd, bodyStart };
  const basis = `${fwmd}\u0000${JSON.stringify(divs)}`;
  const oldCuts = runSync(
    runCuts({ start, text: oldText, context, divs }, basis, undefined, undefined),
  );
  if (oldCuts === undefined) throw new Error(`${label}: initial scan aborted`);
  const oldRun = { start, text: oldText, basis, cuts: oldCuts };

  findCutsCalls.count = 0;
  const incCuts = runSync(
    runCuts({ start, text: newText, context, divs }, basis, oldRun, undefined),
  );
  const calls = findCutsCalls.count;
  const freshCuts = realFindCuts(newText, { context, offset: start, line: 1, divs }) ?? [];
  expect(incCuts, label).toEqual(freshCuts);
  return { calls, cutsLen: freshCuts.length };
}

describe("uncuttable runs skip findCuts on prose edits (#662)", () => {
  const shapes: [string, string][] = [
    ["120 KB paragraph (verses)", `${fill(words, 120_000)}\n`],
    ["120 KB quote", `${fill((i) => `> ${words(i)}`, 120_000)}\n`],
    [
      "100 KB list with {.note}",
      `${fill((i) => (i === 500 ? `- ${words(i)}\n\n  {.note}\n` : `- ${words(i)}`), 100_000)}\n`,
    ],
    ["120 KB numbered lines", `${fill((i) => `${i + 1} ${words(i)}`, 120_000)}\n`],
    ["120 KB ::: div paragraph", `::: {lang=seh}\n${fill(words, 120_000)}\n:::\n`],
  ];

  it.each(shapes)(
    "%s: typing prose triggers 0 findCuts calls and matches a fresh scan",
    (name, text) => {
      for (const ex of [fwmdExtractor, markdownExtractor]) {
        if (name.includes("{.note}") && ex.id === "markdown") continue;
        const format = blockFormatOf(ex);
        const first = scanString(text, format);
        expect(first.outline.runs, `${name} (${ex.id})`).toHaveLength(1);
        expect(first.outline.runs?.[0]?.cuts, `${name} (${ex.id})`).toEqual([]);

        let curText = text;
        let curOutline = first.outline;
        const edits = ["a", " ", "Z", "9", ",", ";", ".", "é"];
        for (let i = 0; i < edits.length; i++) {
          const at = curText.indexOf("changu", curText.length >> 1) + 3 + i;
          const nextText = editAt(curText, at, 0, edits[i] as string);
          findCutsCalls.count = 0;
          const inc = readByBlocks(nextText, format, { previous: curOutline });
          expect(findCutsCalls.count, `${name} (${ex.id}) edit ${JSON.stringify(edits[i])}`).toBe(
            0,
          );
          const fresh = readByBlocks(nextText, format);
          expect(firstDifference(exact(fresh), exact(inc)), `${name} (${ex.id})`).toBe("");

          curText = nextText;
          curOutline = scanString(nextText, format, { previous: curOutline }).outline;
        }
      }
    },
  );
});

describe("soundness on boundary and dangerous edits (#662)", () => {
  it("re-searches when {.note} inside a long list is broken or removed", () => {
    const text = `${fill((i) => (i === 500 ? `- ${words(i)}\n\n  {.note}\n` : `- ${words(i)}`), 40_000)}\n`;
    const format = blockFormatOf(fwmdExtractor);
    const { outline } = scanString(text, format);
    expect(outline.runs?.[0]?.cuts).toEqual([]);

    const noteAt = text.indexOf("{.note}");
    const broken = editAt(text, noteAt, 7, "plain text");
    findCutsCalls.count = 0;
    const inc = readByBlocks(broken, format, { previous: outline });
    expect(findCutsCalls.count).toBeGreaterThan(0);
    const incOutline = scanString(broken, format, { previous: outline }).outline;
    expect(incOutline.blocks.length).toBeGreaterThan(1);
    expect(firstDifference(exact(readByBlocks(broken, format)), exact(inc))).toBe("");
  });

  it("handles line breaks, CRLF splits, BOM, escapes, HTML closers, link refs, and structural markers", () => {
    const cases: [string, string, string, boolean][] = [
      // Splitting / joining lines
      [
        "insert newline making list",
        "alpha beta\ngamma delta\n",
        "alpha beta\n\n- gamma delta\n",
        true,
      ],
      ["delete newline", "alpha beta\ngamma delta\n", "alpha betagamma delta\n", true],
      ["CRLF split with char", "alpha\r\nbeta\r\n", "alpha\rx\nbeta\r\n", true],
      ["CRLF join removing char", "alpha\rx\nbeta\r\n", "alpha\r\nbeta\r\n", true],
      // Leading prefix / marker edits
      ["edit leading digit count", "1234567890. foo\nbar\n", "123456789. foo\nbar\n", true],
      ["turn numbered line into list item", "1 kitabu\n2 changu\n", "1. kitabu\n2 changu\n", true],
      ["empty a list item", "- foo\n- bar\n  {.note}\n", "- \n- bar\n  {.note}\n", true],
      ["drop quote marker", "> alpha\n> beta\n", " alpha\n> beta\n", true],
      [
        "insert div closer inside quote",
        "::: {lang=ab}\nalpha\nbeta\n",
        "::: {lang=ab}\n:::\nbeta\n",
        true,
      ],
      ["insert attr line", "- alpha\n- beta\n- gamma\n", "- alpha\n{.x}\n- beta\n- gamma\n", true],
      // Closing HTML tag toggle inside unclosed HTML block
      [
        "close script tag by editing letter",
        "<script>\n</scrxpt>\n\n- a\n- b\n",
        "<script>\n</script>\n\n- a\n- b\n",
        true,
      ],
      [
        "open script tag by editing letter",
        "<script>\n</script>\n\n- a\n- b\n",
        "<script>\n</scrxpt>\n\n- a\n- b\n",
        true,
      ],
      // Multi-line link reference definitions
      [
        "break refdef destination with space",
        "[ref]:\nhttp://a\n\n- x\n- y\n",
        "[ref]:\nhttp://a b\n\n- x\n- y\n",
        true,
      ],
      [
        "create refdef destination removing space",
        "[ref]:\nhttp://a b\n\n- x\n- y\n",
        "[ref]:\nhttp://a\n\n- x\n- y\n",
        true,
      ],
      [
        "edit multi-line refdef label",
        "[foo\nbar\nbaz]: url\n\n- x\n- y\n",
        "[foo\n \nbaz]: url\n\n- x\n- y\n",
        true,
      ],
      [
        "roll back multi-line refdef title after quote",
        '[r]: u\n"hello\nfoo " \n\n- x\n- y\n',
        '[r]: u\n"hello\nfoo " x\n\n- x\n- y\n',
        true,
      ],
      [
        "complete multi-line refdef title after paren",
        "[r]: u\n(hello\nfoo ) x\n\n- x\n- y\n",
        "[r]: u\n(hello\nfoo ) \n\n- x\n- y\n",
        true,
      ],
      [
        "refdef title continuation without closing quote",
        '[r]: u\n"hello\nfoo bar\nbaz"\n',
        '[r]: u\n"hello\nfoo baz bar\nbaz"\n',
        true,
      ],
      // Backslash escapes
      ["edit after backslash", "alpha \\beta\ngamma\n", 'alpha \\"eta\ngamma\n', true],
      // BOM at offset 0
      ["delete BOM", "\uFEFFalpha\nbeta\n", "alpha\nbeta\n", true],
      ["add BOM", "alpha\nbeta\n", "\uFEFFalpha\nbeta\n", true],
      // Table delimiter and cells inside quote/div
      [
        "table inside div created",
        "::: {lang=ab}\n| a | b |\n| - - |\n| c | d |\n",
        "::: {lang=ab}\n| a | b |\n| - | - |\n| c | d |\n",
        true,
      ],
      [
        "table pipe changed",
        "::: {lang=ab}\n| a | b |\n| - | - |\n| c | d |\n",
        "::: {lang=ab}\n| a b |\n| - | - |\n| c | d |\n",
        true,
      ],
      // PR #734 P1 #1: trailing `|` header edits flip `columnCount` 1 -> 2
      [
        "table trailing pipe letter added",
        "a|\n:---|:---\n| c | d |\n| e | f |\n",
        "a|b\n:---|:---\n| c | d |\n| e | f |\n",
        true,
      ],
      [
        "table trailing pipe space+letter",
        "a| \n:---|:---\n| c | d |\n| e | f |\n",
        "a| b\n:---|:---\n| c | d |\n| e | f |\n",
        true,
      ],
      [
        "table trailing pipe inside div",
        "::: {lang=ab}\na|\n:---|:---\n| c | d |\n| e | f |\n",
        "::: {lang=ab}\na|b\n:---|:---\n| c | d |\n| e | f |\n",
        true,
      ],
      // PR #734 P1 #2: deleting a space or letter assembles HTML closers
      [
        "html type-1 closer assembled from space",
        "<script>\nfoo < /script>\n\n- a\n- b\n",
        "<script>\nfoo </script>\n\n- a\n- b\n",
        true,
      ],
      [
        "html type-1 closer assembled from letter",
        "<script>\nfoo <a/script>\n\n- a\n- b\n",
        "<script>\nfoo </script>\n\n- a\n- b\n",
        true,
      ],
      [
        "html type-1 PRE closer assembled from letter",
        "<pre>\nfoo <a/PRE>\n\n- a\n- b\n",
        "<pre>\nfoo </PRE>\n\n- a\n- b\n",
        true,
      ],
      [
        "html type-1 closer assembled inside div",
        "::: {lang=ab}\n<script>\nfoo < /script>\n\n- a\n- b\n",
        "::: {lang=ab}\n<script>\nfoo </script>\n\n- a\n- b\n",
        true,
      ],
      [
        "html type-2 closer assembled from space",
        "<!--\nfoo -- >\n\n- a\n- b\n",
        "<!--\nfoo -->\n\n- a\n- b\n",
        true,
      ],
      [
        "html type-2 closer assembled from letter",
        "<!--\nfoo -a->\n\n- a\n- b\n",
        "<!--\nfoo -->\n\n- a\n- b\n",
        true,
      ],
      [
        "html type-2 closer assembled inside div",
        "::: {lang=ab}\n<!--\nfoo -- >\n\n- a\n- b\n",
        "::: {lang=ab}\n<!--\nfoo -->\n\n- a\n- b\n",
        true,
      ],
      [
        "html type-3 closer assembled from space",
        "<?\nfoo ? >\n\n- a\n- b\n",
        "<?\nfoo ?>\n\n- a\n- b\n",
        true,
      ],
      [
        "html type-3 closer assembled from letter",
        "<?\nfoo ?a>\n\n- a\n- b\n",
        "<?\nfoo ?>\n\n- a\n- b\n",
        true,
      ],
      [
        "html type-5 closer assembled from first space",
        "<![CDATA[\nfoo ] ]>\n\n- a\n- b\n",
        "<![CDATA[\nfoo ]]>\n\n- a\n- b\n",
        true,
      ],
      [
        "html type-5 closer assembled from second space",
        "<![CDATA[\nfoo ]] >\n\n- a\n- b\n",
        "<![CDATA[\nfoo ]]>\n\n- a\n- b\n",
        true,
      ],
      [
        "html type-5 closer assembled from letter",
        "<![CDATA[\nfoo ]a]>\n\n- a\n- b\n",
        "<![CDATA[\nfoo ]]>\n\n- a\n- b\n",
        true,
      ],
      // PR #734 P1 #3: refdef label continuation across marker-only lines and `]a:`/`] :` assembly
      [
        "refdef closure assembled from letter",
        "[a\n    - \nbar]a: http://u\n2. a\n2. b\n2. c\n",
        "[a\n    - \nbar]: http://u\n2. a\n2. b\n2. c\n",
        true,
      ],
      [
        "refdef closure assembled from space",
        "[a\n    - \nbar] : http://u\n2. a\n2. b\n2. c\n",
        "[a\n    - \nbar]: http://u\n2. a\n2. b\n2. c\n",
        true,
      ],
      [
        "refdef closure broken by inserting letter",
        "[a\n    - \nbar]: http://u\n2. a\n2. b\n2. c\n",
        "[a\n    - \nbar]a: http://u\n2. a\n2. b\n2. c\n",
        true,
      ],
      // PR #734 P3 hardening: `[^fn]: [a` must not treat footnote `]` as closing `[a`
      [
        "footnote line opening unclosed refdef label",
        `[^fn]: [a\n${"x".repeat(995)}\n]: http://u\n{.note}\n\n- b\n- c\n`,
        `[^fn]: [a\n${"x".repeat(996)}\n]: http://u\n{.note}\n\n- b\n- c\n`,
        true,
      ],
      // PR #734 P3 hardening: `[^a] x]: y` must not be skipped as a footnote prefix
      [
        "bracket before late refdef closer",
        "[a\n[^x] y]: z\nbar]a: http://u\n2. a\n2. b\n2. c\n",
        "[a\n[^x] y]: z\nbar]: http://u\n2. a\n2. b\n2. c\n",
        true,
      ],
    ];
    for (const [label, oldText, newText, fwmd] of cases) {
      expectIncrementalMatchesFresh(oldText, newText, fwmd, label);
      expectIncrementalMatchesFresh(oldText, newText, false, `${label} (fwmd=false)`);
    }
  });

  it("re-searches multi-line refdef labels across 4+-space marker-only continuations near 999 code points", () => {
    const markers = [
      "    - ",
      "    + ",
      "    * ",
      "    1. ",
      "    1) ",
      "    >",
      "    > >",
      "    - - ",
    ];
    for (const m of markers) {
      const oldTop = `[a\n${m}\n${"x".repeat(993)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
      const newTop = `[a\n${m}\n${"x".repeat(994)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
      expectIncrementalMatchesFresh(oldTop, newTop, true, `top-level marker ${JSON.stringify(m)}`);
      expectIncrementalMatchesFresh(
        oldTop,
        newTop,
        false,
        `top-level marker ${JSON.stringify(m)} (md)`,
      );
    }
    // Astral characters (2 UTF-16 units per code point) crossing 999 code points.
    const oldAstral = `[a\n    - \n${"😀".repeat(496)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
    const newAstral = `[a\n    - \n${"😀".repeat(497)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
    expectIncrementalMatchesFresh(oldAstral, newAstral, true, "astral code points crossing 999");

    // Inside a list item with 6-space marker-only continuation.
    const oldList = `- [a\n      - \n  ${"x".repeat(993)}\n  ]: http://u\n  {.note}\n\n- b\n- c\n`;
    const newList = `- [a\n      - \n  ${"x".repeat(994)}\n  ]: http://u\n  {.note}\n\n- b\n- c\n`;
    expectIncrementalMatchesFresh(oldList, newList, true, "list marker-only refdef continuation");

    // Leading BOM at offset 0 is stripped by `headLength`; line-0 `[a` must still be seen.
    const oldBom = `\uFEFF[a\n${"x".repeat(996)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
    const newBom = `\uFEFF[a\n${"x".repeat(997)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
    expectIncrementalMatchesFresh(oldBom, newBom, true, "BOM line-0 refdef label");
    expectIncrementalMatchesFresh(oldBom, newBom, false, "BOM line-0 refdef label (md)");

    const oldBomMarker = `\uFEFF[a\n    1. \n${"x".repeat(992)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
    const newBomMarker = `\uFEFF[a\n    1. \n${"x".repeat(993)}\n]: http://u\n{.note}\n\n- b\n- c\n`;
    expectIncrementalMatchesFresh(oldBomMarker, newBomMarker, true, "BOM line-0 refdef + marker");

    // Prose edit after leading BOM on line 0 still fast-skips cleanly.
    const bomProse = expectIncrementalMatchesFresh(
      "\uFEFFkitabu changu\nnyumba mtoto\n",
      "\uFEFFkitabu chxangu\nnyumba mtoto\n",
      true,
      "BOM line-0 prose fast-skip",
    );
    expect(bomProse.calls).toBe(0);
  });

  it("matches fresh scanBlocks on >128 KB documents where a false skip produces wrong cuts or oversize blocks", () => {
    const format = blockFormatOf(fwmdExtractor);
    const cases: [string, string, string, boolean][] = [
      [
        "135 KB trailing-pipe table header",
        `a|\n:---|:---\n${"| kitabu changu | nyumba mtoto |\n".repeat(4100)}`,
        `a|b\n:---|:---\n${"| kitabu changu | nyumba mtoto |\n".repeat(4100)}`,
        true,
      ],
      [
        "140 KB list with marker-only refdef continuation",
        `- [a\n      - \n  ${"x".repeat(993)}\n  ]: http://u\n  {.note}\n\n${"- kitabu changu nyumba mtoto\n".repeat(4800)}`,
        `- [a\n      - \n  ${"x".repeat(994)}\n  ]: http://u\n  {.note}\n\n${"- kitabu changu nyumba mtoto\n".repeat(4800)}`,
        true,
      ],
      [
        "140 KB BOM line-0 refdef label",
        `\uFEFF[a\n${"x".repeat(996)}\n]: http://u\n{.note}\n\n- b\n${"  kitabu changu nyumba mtoto\n".repeat(4800)}- c\n`,
        `\uFEFF[a\n${"x".repeat(997)}\n]: http://u\n{.note}\n\n- b\n${"  kitabu changu nyumba mtoto\n".repeat(4800)}- c\n`,
        false,
      ],
    ];
    for (const [label, oldText, newText, checkMultiBlock] of cases) {
      const prev = scanString(oldText, format).outline;
      expect(prev.blocks.length, `${label} prev`).toBe(1);
      expect(prev.blocks[0]?.oversize, `${label} prev oversize`).toBe("block");

      const inc = scanString(newText, format, { previous: prev }).outline;
      const fresh = scanString(newText, format).outline;
      if (checkMultiBlock) expect(fresh.blocks.length, `${label} fresh blocks`).toBeGreaterThan(1);
      expect(inc.runs?.map((r) => [r.start, r.text.length, r.cuts.length])).toEqual(
        fresh.runs?.map((r) => [r.start, r.text.length, r.cuts.length]),
      );
      expect(inc.blocks.map((b) => [b.start, b.end, b.oversize])).toEqual(
        fresh.blocks.map((b) => [b.start, b.end, b.oversize]),
      );
    }
  });

  it("never skips when start crosses bodyStart or offset 0 changes", () => {
    const context = { fwmd: true, bodyStart: 10 };
    const basis = `true\u0000[]`;
    const oldRun = { start: 0, text: "---\nfwmd: 1\n---\nalpha\nbeta\n", basis, cuts: [] as const };
    const newText = "---\nfwmd: 1\n---\nalpha x\nbeta\n";
    findCutsCalls.count = 0;
    const got = runSync(
      runCuts({ start: 0, text: newText, context, divs: [] }, basis, oldRun, undefined),
    );
    expect(findCutsCalls.count).toBeGreaterThan(0);
    expect(got).toEqual(realFindCuts(newText, { context, offset: 0, line: 1, divs: [] }) ?? []);

    // start 0 -> 1 with different text must not skip.
    const plainCtx = { fwmd: true, bodyStart: 0 };
    const fromZero = { start: 0, text: "alpha\nbeta\n", basis, cuts: [] as const };
    findCutsCalls.count = 0;
    const toOne = runSync(
      runCuts(
        { start: 1, text: "alpha x\nbeta\n", context: plainCtx, divs: [] },
        basis,
        fromZero,
        undefined,
      ),
    );
    expect(findCutsCalls.count).toBeGreaterThan(0);
    expect(toOne).toEqual(
      realFindCuts("alpha x\nbeta\n", { context: plainCtx, offset: 1, line: 1, divs: [] }) ?? [],
    );

    // Shifting identical BOM-prefixed text from offset 0 to >0 must not return stale cuts.
    const bomText = "\uFEFF- a\n- b\n- c\n";
    const bomZeroCuts = realFindCuts(bomText, { context: plainCtx, offset: 0, line: 1, divs: [] });
    const bomOneCuts = realFindCuts(bomText, { context: plainCtx, offset: 1, line: 1, divs: [] });
    expect(bomZeroCuts?.length).toBeGreaterThan(0);
    expect(bomZeroCuts).not.toEqual(bomOneCuts);
    const bomOld = { start: 0, text: bomText, basis, cuts: bomZeroCuts ?? [] };
    findCutsCalls.count = 0;
    const bomGot = runSync(
      runCuts({ start: 1, text: bomText, context: plainCtx, divs: [] }, basis, bomOld, undefined),
    );
    expect(findCutsCalls.count).toBeGreaterThan(0);
    expect(bomGot).toEqual(bomOneCuts?.map((c) => ({ ...c, offset: c.offset - 1 })) ?? []);

    // canSkipFindCuts requires the run's offset to be unchanged from the previous call.
    const shiftedOld = { start: 5, text: "alpha\nbeta\n", basis, cuts: [] as const };
    findCutsCalls.count = 0;
    const shiftedGot = runSync(
      runCuts(
        { start: 10, text: "alpha x\nbeta\n", context: plainCtx, divs: [] },
        basis,
        shiftedOld,
        undefined,
      ),
    );
    expect(findCutsCalls.count).toBeGreaterThan(0);
    expect(shiftedGot).toEqual(
      realFindCuts("alpha x\nbeta\n", { context: plainCtx, offset: 10, line: 1, divs: [] }) ?? [],
    );
  });
});

describe("random edit fuzzer against fresh findCuts (#662)", () => {
  const ALPHABET = [
    "a",
    "b",
    " ",
    "\t",
    "\n",
    "\r",
    "\r\n",
    "\0",
    "0",
    "1",
    "-",
    "+",
    "*",
    "_",
    "=",
    "#",
    ">",
    "<",
    "/",
    "\\",
    "{",
    "}",
    "[",
    "]",
    "(",
    ")",
    '"',
    "'",
    ":",
    ":::",
    "|",
    "`",
    "~",
    ".",
    ",",
    ";",
    "?",
    "!",
    "^",
    "é",
    "\uFEFF",
    "{.note}",
    "  {.note}",
    "]:",
    "</script>",
    "-->",
    "</div>",
    "```",
  ] as const;

  const TEMPLATES = [
    "kitabu changu\nnyumba mtoto\nsafari njema\nrafiki wangu\n",
    "> kitabu changu\n> nyumba mtoto\n> safari njema\n> rafiki wangu\n",
    "- kitabu changu\n- nyumba mtoto\n\n  {.note}\n\n- safari njema\n- rafiki wangu\n",
    "1 kitabu changu\n2 nyumba mtoto\n3 safari njema\n4 rafiki wangu\n",
    "::: {lang=ab}\nkitabu changu\nnyumba mtoto\n:::\n",
    "::: {lang=ab}\n- alpha\n- beta\n- gamma\n:::\n",
    "```\nline one\nline two\n:::\n- a\n- b\n",
    "<script>\nalpha beta\n</scrxpt>\n\n- a\n- b\n",
    '[ref]:\nhttp://example.com\n"multi\nline title"\n\n- a\n- b\n',
    "[foo\nbar\nbaz]: http://example.com\n\n- a\n- b\n",
    "> | a | b |\n> | - | - |\n> | c | d |\n",
    "a|\n:---|:---\n| c | d |\n| e | f |\n",
    "a| \n:---|:---\n| c | d |\n| e | f |\n",
    "<script>\nfoo < /script>\n\n- a\n- b\n",
    "<script>\nfoo <a/script>\n\n- a\n- b\n",
    "<pre>\nfoo <a/PRE>\n\n- a\n- b\n",
    "<!--\nfoo -- >\n\n- a\n- b\n",
    "<!--\nfoo -a->\n\n- a\n- b\n",
    "<?\nfoo ? >\n\n- a\n- b\n",
    "<![CDATA[\nfoo ] ]>\n\n- a\n- b\n",
    "<![CDATA[\nfoo ]a]>\n\n- a\n- b\n",
    `[a\n    - \n${"x".repeat(993)}\n]: http://u\n{.note}\n\n- b\n- c\n`,
    `\uFEFF[a\n${"x".repeat(996)}\n]: http://u\n{.note}\n\n- b\n- c\n`,
    `\uFEFF[a\n    1. \n${"x".repeat(992)}\n]: http://u\n{.note}\n\n- b\n- c\n`,
    "[a\n    - \nbar]a: http://u\n2. a\n2. b\n2. c\n",
    "[a\n    - \nbar] : http://u\n2. a\n2. b\n2. c\n",
    "[^fn]: alpha beta\n  gamma delta\n\n  - a\n  - b\n",
  ];

  it("matches fresh findCuts across 2,000 random edits (fwmd true and false)", () => {
    const r = mulberry32(662_2026);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
    let checked = 0;
    let skipped = 0;
    for (let i = 0; i < 2000; i++) {
      const fwmd = i % 2 === 0;
      const base = pick(TEMPLATES);
      const withEol = r() < 0.2 ? base.replace(/\n/g, "\r\n") : base;
      const oldText = r() < 0.25 && !withEol.startsWith("\uFEFF") ? `\uFEFF${withEol}` : withEol;
      const at = Math.floor(r() * (oldText.length + 1));
      const del = Math.floor(r() * Math.min(6, oldText.length - at + 1));
      const ins = r() < 0.15 ? "" : pick(ALPHABET);
      const newText = editAt(oldText, at, del, ins);
      const divs = r() < 0.25 ? [{ fence: 3, lang: "ab" }] : [];
      const res = expectIncrementalMatchesFresh(oldText, newText, fwmd, `fuzz ${i}`, divs);
      checked++;
      if (res.calls === 0 && oldText !== newText) skipped++;
    }
    expect(checked).toBe(2000);
    // Ensure the fast-skip actually fires on benign edits during fuzzing too.
    expect(skipped).toBeGreaterThan(20);
  });

  it("full readByBlocks with previous matches fresh readByBlocks across 200 random edits on long uncuttable runs", () => {
    const r = mulberry32(662_999);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
    const docs = [
      `${fill(words, 16_000)}\n`,
      `${fill((i) => `> ${words(i)}`, 16_000)}\n`,
      `${fill((i) => (i === 120 ? `- ${words(i)}\n\n  {.note}\n` : `- ${words(i)}`), 16_000)}\n`,
      `::: {lang=seh}\n${fill(words, 16_000)}\n:::\n`,
      `${fill((i) => `${i + 1} ${words(i)}`, 16_000)}\n`,
    ];
    for (let i = 0; i < 200; i++) {
      const ex = i % 2 === 0 ? fwmdExtractor : markdownExtractor;
      const format = blockFormatOf(ex);
      const oldText = pick(docs);
      const prev = scanString(oldText, format).outline;
      const at = Math.floor(r() * (oldText.length + 1));
      const del = Math.floor(r() * Math.min(8, oldText.length - at + 1));
      const ins =
        r() < 0.2
          ? ""
          : pick(["a", " ", "x", ".", ",", "\n", "-", "{.note}", ":::", "|", "`", "<", ">", "\\"]);
      const newText = editAt(oldText, at, del, ins);
      const incScan = scanString(newText, format, { previous: prev }).outline;
      const freshScan = scanString(newText, format).outline;
      expect(
        incScan.blocks.map((b) => [b.start, b.end, b.oversize]),
        `block boundaries fuzz ${i} (${ex.id})`,
      ).toEqual(freshScan.blocks.map((b) => [b.start, b.end, b.oversize]));
      const inc = readByBlocks(newText, format, { previous: prev });
      const fresh = readByBlocks(newText, format);
      const diff = firstDifference(exact(fresh), exact(inc));
      if (diff !== "") throw new Error(`readByBlocks fuzz ${i} (${ex.id}): ${diff}`);
    }
  }, 60_000);
});
