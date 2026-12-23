/** Block ends that depend on the list they stand in (#664): each document reads by blocks as it reads whole. */
import { describe, expect, it } from "vitest";
import { blockFormatOf, fwmdExtractor, markdownExtractor, readBlock } from "../src/index.ts";
import { exact, firstDifference, scanString } from "./block-helpers.ts";

const SLOW = 60_000;

function expectSame(text: string, ex: typeof markdownExtractor): void {
  const { source, outline } = scanString(text, blockFormatOf(ex));
  const read = outline.blocks.map((_b, i) => readBlock(source, outline, i, { checkAnyway: false }));
  expect(outline.blocks.filter((b) => b.oversize).length, ex.id).toBe(0);
  const got = {
    spans: read.flatMap((r) => r?.spans ?? []),
    diagnostics: read.flatMap((r) => r?.diagnostics ?? []),
  };
  expect(firstDifference(exact(ex.extract(text)), exact(got)), ex.id).toBe("");
}

describe("a fence or HTML block far down a long list (#664)", () => {
  const list = "- item zorp blento\n".repeat(1800);
  const tail = `\n\n\`\`\`\na\n\nb\n\`\`\`\n\n${"Zorp blento quix glarn mivu tako sene.\n\n".repeat(3500)}`;
  it.each([
    ["a fence opened on a marker line", "- ```\n  code\n  ```\n- b"],
    ["a fence left open in an item", "- a\n  ```\n  code\n- b"],
  ])(
    "%s",
    (_, middle) => {
      for (const ex of [markdownExtractor, fwmdExtractor]) expectSame(list + middle + tail, ex);
    },
    SLOW,
  );

  it(
    "a comment left open after a <div> in an item hides what follows it",
    () => {
      const items = "- item zorp blento quix glarn mivu tako\n".repeat(900);
      const text = `${items}- a\n  <div>\n<!-- quix\n\nglarn\n`;
      for (const ex of [markdownExtractor, fwmdExtractor]) expectSame(text, ex);
    },
    SLOW,
  );
});
