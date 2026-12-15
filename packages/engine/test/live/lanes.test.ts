import { copyFileSync, cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, it } from "vitest";
import { BACKGROUND_BATCH, ServeEngine } from "../../src/index.ts";

// Request lanes (#437) on the tam sample with the pinned PanGloss: a quick fix asked while a workspace scan keeps
// `check` batches queued answers before the scan is over, and within the 20 s VS Code gives a code action.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

describe.skipIf(!bin || !tam)("request lanes on the tam sample (#437)", () => {
  it("answers a suggest during a background scan before the scan ends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-lanes-"));
    const copy = join(dir, "tam.fwdata");
    copyFileSync(tam as string, copy);
    try {
      cpSync(join(tam as string, "..", "WritingSystemStore"), join(dir, "WritingSystemStore"), {
        recursive: true,
      });
    } catch {
      // optional
    }
    const index = await ProjectIndex.build(copy, {});
    const stems = [
      ...new Set(
        index
          .entryIds()
          .flatMap((id) =>
            Object.values(index.entry(id)?.lexemeForm ?? {}).filter((f) => /^[஀-௿]+$/.test(f)),
          ),
      ),
    ];
    const endings = ["கிறான்", "ான்", "வான்", "ில்", "ை", "ின்", "ுக்கு", "ால்"];
    const words = stems.flatMap((s) => endings.map((e) => s + e));
    expect(words.length).toBeGreaterThan(5000);
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 180_000 });
    try {
      expect(await engine.loadProject(copy)).toEqual({ ok: true, value: undefined });
      const typo = `${words[0]?.slice(0, -1)}ஃ`;
      await engine.suggest(typo); // the first suggest may wait for the screen to build
      let next = 0;
      const batches = Math.ceil(words.length / BACKGROUND_BATCH);
      const scan = Promise.all(
        Array.from({ length: 6 }, async () => {
          while (next < batches) {
            const at = next++ * BACKGROUND_BATCH;
            await engine.check(words.slice(at, at + BACKGROUND_BATCH), { lane: "background" });
          }
        }),
      );
      await new Promise((r) => setTimeout(r, 300));
      const queued = batches - next;
      const t0 = Date.now();
      const r = await engine.suggest(typo, { lane: "interactive" });
      const waited = Date.now() - t0;
      const queuedAfter = batches - next;
      expect(r.ok).toBe(true);
      expect(waited).toBeLessThan(10_000);
      // It was not queued behind the scan: most of the scan was still to go when it answered.
      expect(queued).toBeGreaterThan(0);
      expect(queuedAfter).toBeGreaterThan(queued / 2);
      await scan;
    } finally {
      await engine.dispose();
    }
  }, 120_000);
});
