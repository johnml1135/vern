import { describe, expect, it } from "vitest";
import { extractFiles } from "../src/index.ts";

const big = `${"வீடு மரம் and the house.\n\n".repeat(9000)}`;

describe("a large Markdown file is read in parts with the event loop turning between them (#253)", () => {
  it("gives the event loop turns while it reads, and the same spans as a small slice", async () => {
    let turns = 0;
    const timer = setInterval(() => turns++, 0);
    const [slow] = await extractFiles([{ path: "a.md", text: big }], { sliceMs: 1 });
    clearInterval(timer);
    const [fast] = await extractFiles([{ path: "a.md", text: big }], { sliceMs: 60_000 });
    expect(turns).toBeGreaterThan(2);
    expect(slow && "extraction" in slow && slow.extraction.spans.length).toBe(9000);
    expect(slow).toEqual(fast);
  }, 30_000);

  it("leaves a file out when an abort comes while it is being read", async () => {
    const abort = new AbortController();
    const files = [{ path: "a.md", text: big }];
    setTimeout(() => abort.abort(), 0);
    const got = await extractFiles(files, { sliceMs: 1, signal: abort.signal });
    expect(got).toEqual([]);
  }, 30_000);
});
