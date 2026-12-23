/**
 * Texts on which FWMD's parser once looped until memory ran out, or dropped what followed an attribute block (#690).
 * They are read in a child process with little memory and a time limit, so that a loop fails the test, not the run.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const url = (file: string): string => pathToFileURL(join(import.meta.dirname, file)).href;

const child = `
  const { blockFormatOf, fwmdExtractor } = await import(${JSON.stringify(url("../src/index.ts"))});
  const { readByBlocks } = await import(${JSON.stringify(url("block-helpers.ts"))});
  const text = process.env.FWMD_TEXT;
  const spans = (e) => e.spans.map((s) => ({ text: s.text, at: Array.from(s.text, (_, i) => s.map.toRaw(i)) }));
  const whole = spans(fwmdExtractor.extract(text));
  const blocks = spans(readByBlocks(text, blockFormatOf(fwmdExtractor)));
  console.log(JSON.stringify({ whole, blocks }));
`;

interface Read {
  text: string;
  at: number[];
}

function read(text: string): { whole: Read[]; blocks: Read[] } {
  const r = spawnSync(process.execPath, ["--max-old-space-size=128", "--input-type=module"], {
    input: child,
    env: { ...process.env, FWMD_TEXT: text },
    encoding: "utf8",
    timeout: 20_000,
  });
  expect(r.status, `${r.signal ?? ""}\n${r.stderr.slice(-2000)}`).toBe(0);
  return JSON.parse(r.stdout) as { whole: Read[]; blocks: Read[] };
}

describe("FWMD texts the parser once failed on (#690)", () => {
  for (const [text, words] of [
    ["a \\{.v}{.v}", "a {.v}"],
    ["a \\{lang=ta}{lang=ta}", "a {lang=ta}"],
    ["[w]{.a}x.b}", "wx.b}"],
    ["a [w]{.a}x.b} z", "a wx.b} z"],
  ] as const) {
    it(`reads ${text}, whole and by block`, () => {
      const got = read(text);
      for (const spans of [got.whole, got.blocks]) {
        expect(spans.map((s) => s.text).join("")).toBe(words);
        for (const span of spans)
          for (const [i, at] of span.at.entries()) {
            const c = span.text[i] as string;
            // A backslash escape maps to its backslash.
            expect(text[at] === "\\" ? text[at + 1] : text[at], `${c} at ${at}`).toBe(c);
          }
      }
    });
  }
});
