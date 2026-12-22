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

  it("a 5 MB .fw.md file with fenced glosses is read without the host stopping for more than 250 ms (#264)", async () => {
    const block = `[மரம் வீடு house]{lang=ta}\n\n\`\`\`{.gloss}\n\\tx-ta  மரம் வீடு\n\n\\ft-en  tree house\n\`\`\`\n\n`;
    const text = `---\nfwmd: 1\nvernacular: ta\n---\n\n${block.repeat(Math.ceil(5_000_000 / block.length))}`;
    // This thread's CPU time between two turns of the loop: the read's own stalls, which a busy machine cannot add to.
    // Up to three reads, ending at the first that is under the limit (a collection pause is not the code's).
    const cpuMs = () => {
      const { user, system } = process.threadCpuUsage();
      return (user + system) / 1000;
    };
    const rounds: number[] = [];
    let got: Awaited<ReturnType<typeof extractFiles>>[number] | undefined;
    for (let round = 0; round < 3; round++) {
      let last = cpuMs();
      let worst = 0;
      const timer = setInterval(() => {
        const now = cpuMs();
        worst = Math.max(worst, now - last);
        last = now;
      }, 20);
      [got] = await extractFiles([{ path: "g.fw.md", text }]);
      clearInterval(timer);
      // The read after the last turn has no timer to measure it.
      rounds.push(Math.max(worst, cpuMs() - last));
      if (Math.min(...rounds) < 250) break;
    }
    const worst = Math.min(...rounds);
    const spans = got && "extraction" in got ? got.extraction.spans : [];
    expect(spans.length).toBeGreaterThan(10_000);
    // The words of the last line are read too (a squiggle can land there), not only the first parts.
    expect(Math.max(...spans.map((s) => s.raw[1]))).toBeGreaterThan(text.length - 200);
    expect(worst).toBeLessThan(250);
  }, 120_000);
});
