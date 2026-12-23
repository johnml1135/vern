/**
 * The four things design.md says the first build step must show, as tests:
 *  1. every shape is scanned in steps of about 16 KB of text (a huge list with no blank line, a 4 MB paragraph, HTML that
 *     never closes, nesting, front matter, `:::` fences, thousands of link definitions);
 *  2. the text is taken in line ranges and never joined into one string;
 *  3. a scan or a read gives up when its signal aborts, within a step;
 *  4. a line over 100 KB is a block of its own that is not read unless the caller says "check anyway".
 * What each step reads from the source is counted (deterministic); how long it takes is measured and printed, with a loose bound.
 */
import { describe, expect, it } from "vitest";
import {
  type BlockFormat,
  type BlockOutline,
  blockFormatOf,
  DEFAULT_SLICE_MS,
  drive,
  fwmdExtractor,
  jsonExtractor,
  LIMITS,
  markdownExtractor,
  plainTextExtractor,
  RANGE_CHARS,
  readBlock,
  readBlocks,
  scanBlocks,
  stringSource,
  usfmExtractor,
} from "../src/index.ts";
import { exact, measure, runSync, scanString, spySource } from "./block-helpers.ts";

const w = (i: number) => `w${(i * 7919) % 1000}x`;
const rep = (n: number, f: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => f(i)).join("\n");

/**
 * The most one step reads: a chunk once doubled, or a line range, plus the lines `canCutBefore` looks back over (it
 * gives up after 1,000).
 */
const STEP_CHARS = LIMITS.chunkChars * LIMITS.maxChunkGrowth + 2 * RANGE_CHARS;

interface Shape {
  name: string;
  format: BlockFormat;
  text: string;
  /** Blocks the scan must flag as too long to read (the ones with no safe cut point). */
  oversize?: string;
}

const md: BlockFormat = { kind: "markdown" };
const fwmd: BlockFormat = { kind: "fwmd" };
const plain: BlockFormat = { kind: "plain" };

const SHAPES: Shape[] = [
  {
    name: "list of 300,000 lines, no blank line",
    format: md,
    text: rep(300_000, (i) => `- ${w(i)} ${w(i + 1)}`),
    oversize: "block",
  },
  {
    name: "one list item with 300,000 nested items",
    format: md,
    text: `- top\n${rep(300_000, (i) => `  - ${w(i)}`)}`,
    oversize: "block",
  },
  {
    name: "nested list with no cut point (indent 6)",
    format: md,
    text: `- top\n${rep(20_000, (i) => `      - ${w(i)} ${w(i + 1)}`)}\n\nAfter.`,
    oversize: "block",
  },
  {
    name: "one paragraph of 56,000 lines (3 MB)",
    format: md,
    text: rep(56_000, (i) => Array.from({ length: 10 }, (_, k) => w(i + k)).join(" ")),
    oversize: "block",
  },
  {
    name: "HTML block that never closes (2 MB)",
    format: md,
    text: `<div>\n${rep(200_000, (i) => `${w(i)} ${w(i + 1)}`)}`,
  },
  {
    name: "fence that never closes (2 MB)",
    format: md,
    text: `\`\`\`\n${rep(200_000, (i) => `${w(i)} ${w(i + 1)}`)}`,
  },
  {
    name: "block quote of 300,000 lines",
    format: md,
    text: rep(300_000, (i) => `> ${w(i)} ${w(i + 1)}`),
    oversize: "block",
  },
  {
    name: "table of 300,000 rows",
    format: md,
    text: `| a | b |\n| - | - |\n${rep(300_000, (i) => `| ${w(i)} | ${w(i + 1)} |`)}`,
    oversize: "block",
  },
  {
    name: "quotes in lists in quotes",
    format: md,
    text: rep(20_000, (i) => `> > - ${w(i)}\n> >   - ${w(i)}`),
    oversize: "block",
  },
  {
    name: "front matter of 20,000 lines",
    format: fwmd,
    text: `---\nfwmd: 1\nvernacular: tam\n${rep(20_000, (i) => `k${i}: ${w(i)}`)}\n---\n\nText ${w(1)}.\n`,
  },
  {
    name: "front matter that never closes",
    format: md,
    text: `---\n${rep(100_000, (i) => `k${i}: ${w(i)}`)}\n`,
    oversize: "block",
  },
  {
    name: "10,000 `:::` divs",
    format: fwmd,
    text: rep(10_000, (i) => `::: {lang=abc}\n${w(i)} text\n:::`),
    oversize: "block",
  },
  {
    name: "20,000 link definitions and their uses",
    format: md,
    text: `${rep(20_000, (i) => `[l${i}]: http://x/${i}`)}\n\n${rep(2000, (i) => `Use [l${i * 7}] and [x][l${i}].\n`)}`,
    oversize: "block",
  },
  {
    name: "plain text of 200,000 lines (8 MB)",
    format: plain,
    text: rep(200_000, (i) => Array.from({ length: 7 }, (_, k) => w(i + k)).join(" ")),
  },
  {
    name: "plain paragraph of 56,000 lines",
    format: plain,
    text: rep(56_000, (i) => Array.from({ length: 9 }, (_, k) => w(i + k)).join(" ")),
  },
];

describe("1. every shape is scanned in steps of about 16 KB", () => {
  const rows: Record<string, string | number>[] = [];
  it.each(SHAPES)("$name", ({ name, format, text, oversize }) => {
    const spy = spySource(text);
    const { result: outline, stats } = measure(scanBlocks(spy.source, format), spy);
    expect(outline).toBeDefined();
    const blocks = (outline as BlockOutline).blocks;
    // Blocks tile the text exactly.
    expect(blocks[0]?.start).toBe(0);
    for (let i = 1; i < blocks.length; i++)
      expect((blocks[i] as { start: number }).start).toBe((blocks[i - 1] as { end: number }).end);
    expect(blocks.at(-1)?.end).toBe(text.length);
    // No step read more than a chunk and a half's worth of lines.
    expect(stats.maxStepChars).toBeLessThanOrEqual(STEP_CHARS);
    // Nothing is flagged unread but the block that has no cut point.
    const flagged = [...new Set(blocks.flatMap((b) => (b.oversize ? [b.oversize] : [])))];
    expect(flagged.join()).toBe(oversize ?? "");
    // The time of a step is not asserted tightly (a loaded CI machine); this bound catches a step that is a whole parse.
    expect(stats.maxStepMs).toBeLessThan(250);
    rows.push({
      shape: name,
      MB: Number((text.length / 1e6).toFixed(1)),
      blocks: blocks.length,
      steps: stats.steps,
      "max chars a step read": stats.maxStepChars,
      "max step ms": Number(stats.maxStepMs.toFixed(1)),
      "total ms": Math.round(stats.totalMs),
    });
  });
  it("prints the table", () => {
    console.table(rows);
  });
});

describe("2. the text is read in line ranges and never joined", () => {
  it("a scan and a read of a 1 MB document ask for ranges, never for the document", () => {
    const text = rep(
      20_000,
      (i) => `${w(i)} ${w(i + 1)} *${w(i + 2)}* and [${w(i + 3)}](u)${i % 7 === 0 ? "\n" : ""}`,
    );
    for (const format of [md, fwmd, plain]) {
      const spy = spySource(text);
      const outline = runSync(scanBlocks(spy.source, format));
      expect(outline).toBeDefined();
      const scanCalls = spy.calls;
      expect(scanCalls).toBeGreaterThan(100);
      expect(spy.longest).toBeLessThanOrEqual(RANGE_CHARS + 1024);
      expect(spy.longest).toBeLessThan(text.length / 20);
      const r = runSync(readBlocks(spy.source, outline as BlockOutline));
      expect(r?.spans.length).toBeGreaterThan(0);
      expect(spy.calls).toBeGreaterThan(scanCalls);
      expect(spy.longest).toBeLessThanOrEqual(RANGE_CHARS + 1024);
    }
  }, 120_000);

  it("a text source has no way to ask for the whole text: only line ranges, offsets and line numbers", () => {
    // The interface itself is the proof: `TextSource` has `text(fromLine, toLine)` and cheap offset/line lookups, and
    // the scanner never calls `text(0, lineCount)` (the spy would see a call as long as the document).
    const text = rep(30_000, (i) => `${w(i)} ${w(i + 1)}`);
    const spy = spySource(text);
    runSync(scanBlocks(spy.source, md));
    expect(spy.longest).toBeLessThanOrEqual(RANGE_CHARS + 1024);
    expect(spy.longest).toBeLessThan(text.length / 8);
    expect(Object.keys(spy.source).sort()).toEqual([
      "length",
      "lineAt",
      "lineCount",
      "offsetAt",
      "text",
    ]);
  });
});

describe("3. a scan or read gives up when its signal aborts", () => {
  const text = rep(60_000, (i) => `${w(i)} ${w(i + 1)} *${w(i + 2)}*${i % 9 === 0 ? "\n" : ""}`);

  it.each([
    ["markdown", md],
    ["fwmd", fwmd],
    ["plain", plain],
  ] as const)("%s: the scan stops within one step of the abort", (_n, format) => {
    const full = spySource(text);
    runSync(scanBlocks(full.source, format));
    const control = new AbortController();
    const abortAt = 40;
    const spy = spySource(text, (calls) => {
      if (calls === abortAt) control.abort();
    });
    const result = runSync(scanBlocks(spy.source, format, { signal: control.signal }));
    expect(result).toBeUndefined();
    // After the call that aborted, at most the step in progress goes on to its end.
    expect(spy.calls).toBeLessThanOrEqual(abortAt + 8);
    expect(spy.calls).toBeLessThan(full.calls / 5);
  });

  it("a signal that is already aborted does no work at all", () => {
    const spy = spySource(text);
    const control = new AbortController();
    control.abort();
    expect(runSync(scanBlocks(spy.source, md, { signal: control.signal }))).toBeUndefined();
    expect(spy.calls).toBeLessThanOrEqual(1);
  });

  it("the second pass (naming blocks) gives up too", () => {
    const control = new AbortController();
    const full = spySource(text);
    runSync(scanBlocks(full.source, plain));
    // Cut points of plain text need `lineCount / ~1000` ranges; abort well after them, inside the hashing pass.
    const spy = spySource(text, (calls) => {
      if (calls === Math.floor(full.calls * 0.75)) control.abort();
    });
    expect(runSync(scanBlocks(spy.source, plain, { signal: control.signal }))).toBeUndefined();
    expect(spy.calls).toBeLessThanOrEqual(Math.floor(full.calls * 0.75) + 2);
  });

  it("a read gives up between the ranges of a long block, and returns nothing for an answer that is stale", () => {
    // A 600 KB block with no cut point, read on request ("check anyway"): joined from ranges, so it can be stopped.
    const long = `- top\n${rep(20_000, (i) => `      - ${w(i)} ${w(i + 1)}`)}\n\nAfter.\n`;
    const { outline } = scanString(long, md);
    const index = outline.blocks.findIndex((b) => b.oversize === "block");
    expect(index).toBeGreaterThanOrEqual(0);
    const control = new AbortController();
    const spy = spySource(long, (calls) => {
      if (calls === 3) control.abort();
    });
    const r = readBlock(spy.source, outline, index, { checkAnyway: true, signal: control.signal });
    expect(r).toBeUndefined();
    expect(spy.calls).toBeLessThanOrEqual(4);
    // Not aborted: the same read gives spans.
    const ok = readBlock(stringSource(long), outline, index, { checkAnyway: true });
    expect(ok?.spans.length).toBeGreaterThan(0);
    // Aborted before it starts: nothing is read.
    const late = new AbortController();
    late.abort();
    const spy2 = spySource(long);
    expect(
      readBlock(spy2.source, outline, index, { checkAnyway: true, signal: late.signal }),
    ).toBeUndefined();
    expect(spy2.calls).toBe(0);
  });

  it("an edit that aborts the signal while a driven scan waits for the host drops the scan", async () => {
    // What `Doc.signal` does: the edit handler aborts, the scan is closed at its next step and no outline is made.
    const control = new AbortController();
    const spy = spySource(text);
    let turns = 0;
    let t = 0;
    const result = await drive(scanBlocks(spy.source, md, { signal: control.signal }), {
      sliceMs: 1,
      now: () => (t += 0.5),
      yieldTurn: async () => {
        turns++;
        if (turns === 3) control.abort(); // the user types a key during the third turn the host is given
      },
      signal: control.signal,
    });
    expect(result).toBeUndefined();
    expect(turns).toBe(3);
    const full = spySource(text);
    runSync(scanBlocks(full.source, md));
    expect(spy.calls).toBeLessThan(full.calls / 10);
  });
});

describe("4. a line over 100 KB is a block of its own, read only on request", () => {
  const long = `${"zorp blento ".repeat(10_000)}quix`; // 120 KB on one line
  const doc = `First paragraph.\n\n${long}\n\nLast paragraph.\n`;

  it.each([
    ["markdown", markdownExtractor],
    ["fwmd", fwmdExtractor],
    ["plain", plainTextExtractor],
  ] as const)("%s: noticed, skipped by default, read with check anyway", (_n, ex) => {
    const format = blockFormatOf(ex);
    const { source, outline } = scanString(doc, format);
    const flagged = outline.blocks.filter((b) => b.oversize !== undefined);
    expect(flagged).toHaveLength(1);
    const block = flagged[0];
    expect(block?.oversize).toBe("line");
    expect(doc.slice(block?.start, block?.end)).toBe(`${long}\n`);
    const index = outline.blocks.indexOf(block as NonNullable<typeof block>);
    // The default: an explicit outcome, no spans, a diagnostic that names the whole line.
    const skipped = readBlock(source, outline, index);
    expect(skipped?.skipped).toBe("line");
    expect(skipped?.spans).toEqual([]);
    expect(skipped?.diagnostics.map((d) => [d.code, d.severity, d.raw])).toEqual([
      ["blocks.line-too-long", "info", [block?.start, block?.end]],
    ]);
    // Check anyway: the line is read.
    const read = readBlock(source, outline, index, { checkAnyway: true });
    expect(read?.skipped).toBeUndefined();
    expect(read?.spans.map((s) => s.text).join(" ")).toContain("zorp blento zorp blento");
    expect(
      read?.spans.every((s) => s.raw[0] >= (block?.start ?? 0) && s.raw[1] <= (block?.end ?? 0)),
    ).toBe(true);
    // The other blocks read as they always did, with or without it.
    const others = outline.blocks.map((_, i) => i).filter((i) => i !== index);
    const words = others
      .flatMap((i) => readBlock(source, outline, i)?.spans.map((s) => s.text) ?? [])
      .join("|");
    expect(words).toContain("First paragraph.");
    expect(words).toContain("Last paragraph.");
  });

  it("a 4 MB line does not stop the host: no step reads it but the one that names it", () => {
    const text = `Before.\n\n${"zorp blento ".repeat(350_000)}\n\nAfter.\n`;
    for (const format of [md, fwmd, plain]) {
      const spy = spySource(text);
      const { result, stats } = measure(scanBlocks(spy.source, format), spy);
      expect(result?.blocks.some((b) => b.oversize === "line")).toBe(true);
      // The scan never gave the line to markdown-it: it was fetched once, to be hashed in 16 KB steps.
      expect(spy.sizes.filter((n) => n > STEP_CHARS)).toHaveLength(1);
      expect(stats.steps).toBeGreaterThan(250);
      expect(stats.maxStepMs).toBeLessThan(250);
    }
  });

  it("a whole-file format over 100 KB (JSON) is noticed, and read on request; USFM has no limit", () => {
    const json = JSON.stringify({
      items: Array.from({ length: 4000 }, (_, i) => ({ name: `Zorp ${w(i)} blento` })),
    });
    expect(json.length).toBeGreaterThan(LIMITS.wholeFileChars);
    const format = blockFormatOf(jsonExtractor);
    const { source, outline } = scanString(json, format);
    expect(outline.blocks).toHaveLength(1);
    expect(outline.blocks[0]?.oversize).toBe("file");
    const skipped = readBlock(source, outline, 0);
    expect(skipped?.skipped).toBe("file");
    expect(skipped?.spans).toEqual([]);
    expect(
      exact(readBlock(source, outline, 0, { checkAnyway: true }) ?? { spans: [], diagnostics: [] }),
    ).toEqual(exact(jsonExtractor.extract(json)));
    // Under the limit it is read at once.
    const small = JSON.stringify({ a: "Zorp blento quix" });
    const s = scanString(small, format);
    expect(s.outline.blocks[0]?.oversize).toBeUndefined();
    expect(readBlock(s.source, s.outline, 0)?.spans.length).toBeGreaterThan(0);
    const usfm = `\\id GEN\n${"\\p\n\\v 1 Zorp blento quix.\n".repeat(8000)}`;
    expect(usfm.length).toBeGreaterThan(LIMITS.wholeFileChars);
    expect(
      scanString(usfm, blockFormatOf(usfmExtractor)).outline.blocks[0]?.oversize,
    ).toBeUndefined();
  });

  it("a Markdown block over 128 KB that no cut point splits is flagged `block`, and reads with check anyway", () => {
    const text = `- top\n${rep(20_000, (i) => `      - ${w(i)} ${w(i + 1)}`)}\n\nAfter.\n`;
    const { source, outline } = scanString(text, md);
    const big = outline.blocks.findIndex((b) => b.oversize === "block");
    expect(big).toBeGreaterThanOrEqual(0);
    expect(readBlock(source, outline, big)?.skipped).toBe("block");
    expect(readBlock(source, outline, big, { checkAnyway: true })?.spans.length).toBeGreaterThan(0);
  });
});

describe("the driver gives the host a turn between slices", () => {
  it("runs until the slice is used, then yields, and finishes with the scan's result", async () => {
    const text = rep(20_000, (i) => `${w(i)} ${w(i + 1)}${i % 50 === 0 ? "\n" : ""}`);
    let t = 0;
    let turns = 0;
    const outline = await drive(scanBlocks(stringSource(text), md), {
      now: () => (t += 1),
      yieldTurn: async () => {
        turns++;
      },
    });
    expect(outline?.blocks.length).toBeGreaterThan(10);
    // A fake clock moving 1 ms per reading: a turn about every 4.5 steps.
    expect(turns).toBeGreaterThan(50);
    expect(DEFAULT_SLICE_MS).toBe(4.5);
    const direct = runSync(scanBlocks(stringSource(text), md));
    expect(outline?.blocks.map((b) => b.key)).toEqual(direct?.blocks.map((b) => b.key));
  });
});
