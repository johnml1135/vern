// The extension host's per-edit cost on a very large Guide (#264): one parse per document version, a linear
// line map and a bounded message to the page. Counts and bounds, no sleeps.
import type { Block } from "@vern/fwmd";
import { describe, expect, it } from "vitest";
import { blockStartLines } from "./guide-sync.ts";

describe("blockStartLines on a 5 MB document", () => {
  it("is linear: 18,000 blocks over 280,000 lines in well under a second", () => {
    const lines: string[] = [];
    const blocks: Block[] = [];
    let offset = 0;
    for (let i = 0; i < 282_000; i++) {
      const l = `line ${i} some words to fill the line out a bit more`;
      if (i % 15 === 0)
        blocks.push({
          kind: "paragraph",
          range: { start: offset, end: offset + l.length },
        } as unknown as Block);
      lines.push(l);
      offset += l.length + 1;
    }
    const text = lines.join("\n");
    expect(text.length).toBeGreaterThan(14_000_000 / 3);
    const t0 = performance.now();
    const starts = blockStartLines(text, blocks);
    const ms = performance.now() - t0;
    expect(starts[1]).toBe(15);
    expect(starts.at(-1)).toBe(281_985);
    expect(ms).toBeLessThan(500);
  });
});
