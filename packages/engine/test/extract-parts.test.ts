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
    // A span's map keeps its numbers in an array shared with the maps built near it, so maps are compared by what they answer.
    const seen = (f: typeof slow) =>
      f && "extraction" in f
        ? f.extraction.spans.map((s) => ({
            text: s.text,
            raw: s.raw,
            languages: s.languages,
            checkpoints: s.map.checkpoints,
            end: s.map.toRaw(s.text.length),
          }))
        : f;
    expect(seen(slow)).toEqual(seen(fast));
  }, 30_000);

  it("leaves a file out when an abort comes while it is being read", async () => {
    const abort = new AbortController();
    const files = [{ path: "a.md", text: big }];
    setTimeout(() => abort.abort(), 0);
    const got = await extractFiles(files, { sliceMs: 1, signal: abort.signal });
    expect(got).toEqual([]);
  }, 30_000);

  it("a 5 MB FWMD Guide with fenced glosses is read without the host stopping for more than 250 ms (#264)", async () => {
    const block = `[மரம் வீடு house]{lang=ta}\n\n\`\`\`{.gloss}\n\\tx-ta  மரம் வீடு\n\n\\ft-en  tree house\n\`\`\`\n\n`;
    const text = `---\nfwmd: 1\nvernacular: ta\n---\n\n${block.repeat(Math.ceil(5_000_000 / block.length))}`;
    // The loop's own lateness, as the extension host's heartbeat measures it. The quietest of three reads: a busy
    // machine (CI shares its cores) adds a stall that is not the code's.
    const rounds: number[] = [];
    let got: Awaited<ReturnType<typeof extractFiles>>[number] | undefined;
    for (let round = 0; round < 3; round++) {
      let last = Date.now();
      let worst = 0;
      const timer = setInterval(() => {
        const now = Date.now();
        worst = Math.max(worst, now - last - 20);
        last = now;
      }, 20);
      [got] = await extractFiles([{ path: "g.fw.md", text }]);
      clearInterval(timer);
      rounds.push(worst);
    }
    const worst = Math.min(...rounds);
    const spans = got && "extraction" in got ? got.extraction.spans : [];
    expect(spans.length).toBeGreaterThan(10_000);
    // The words of the last line are read too (a squiggle can land there), not only the first parts.
    expect(Math.max(...spans.map((s) => s.raw[1]))).toBeGreaterThan(text.length - 200);
    expect(worst).toBeLessThan(250);
  }, 120_000);
});
