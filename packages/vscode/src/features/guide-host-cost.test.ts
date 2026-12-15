// The extension host's per-edit cost on a very large Guide (#264): one parse per document version, a linear
// line map, idle refresh instead of a maximum wait, and a bounded message to the page. Counts and bounds, no sleeps.
import type { Block } from "@vern/fwmd";
import { describe, expect, it } from "vitest";
import { refreshTimings } from "./guide-query-refresh.ts";
import { blockStartLines } from "./guide-sync.ts";
import { VersionCache } from "./guide-version-cache.ts";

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

describe("VersionCache", () => {
  it("computes once per (key, version) and again after the version moves", () => {
    let calls = 0;
    const cache = new VersionCache<number>();
    const make = () => ++calls;
    expect(cache.get("a", 1, make)).toBe(1);
    expect(cache.get("a", 1, make)).toBe(1);
    expect(cache.get("a", 2, make)).toBe(2);
    expect(cache.get("b", 1, make)).toBe(3);
    expect(calls).toBe(3);
  });
  it("forgets a key and clears everything", () => {
    let calls = 0;
    const cache = new VersionCache<number>();
    const make = () => ++calls;
    cache.get("a", 1, make);
    cache.forget("a");
    cache.get("a", 1, make);
    cache.clear();
    cache.get("a", 1, make);
    expect(calls).toBe(3);
  });
});

describe("refreshTimings", () => {
  it("keeps the usual debounce with a maximum wait for an ordinary Guide", () => {
    expect(refreshTimings(1_600)).toEqual({ delayMs: 150, maxWaitMs: 2000 });
  });
  it("waits for a quiet pause, with no maximum wait, on a very large Guide", () => {
    const t = refreshTimings(100_000);
    expect(t.delayMs).toBeGreaterThanOrEqual(1000);
    expect(t.maxWaitMs).toBe(Number.POSITIVE_INFINITY);
  });
});
