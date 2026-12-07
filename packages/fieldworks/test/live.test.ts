import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { openProject, ProjectIndex } from "../src/index.ts";

// VERN_TEST_FWDATA points at a COPY of a project (never the original); skipped when unset.
const fwdata = process.env.VERN_TEST_FWDATA;

describe.skipIf(!fwdata)("live project", () => {
  test("counts are non-zero and an entry card has a gloss", async () => {
    const cache = mkdtempSync(join(tmpdir(), "vern-live-cache-"));
    const h = await openProject(fwdata as string, { cacheDir: cache });
    const t0 = performance.now();
    const ix = await ProjectIndex.build(h.cachedPath, {
      repositoryDir: process.env.VERN_TEST_WS_REPO,
    });
    console.log(
      `index build ${Math.round(performance.now() - t0)} ms`,
      ix.counts(),
      dirname(h.cachedPath),
    );
    const c = ix.counts();
    expect(c.entries).toBeGreaterThan(0);
    expect(c.senses).toBeGreaterThan(0);
    expect(c.allomorphs).toBeGreaterThan(0);
    expect(c.morphTypes).toBeGreaterThan(0);
    expect(c.partsOfSpeech).toBeGreaterThan(0);
    expect(ix.ws().length).toBeGreaterThan(0);
    const withGloss = ix
      .entryIds()
      .map((id) => ix.entry(id))
      .find((e) => e?.senses.some((s) => Object.keys(s.gloss).length > 0));
    expect(withGloss).toBeDefined();
    expect(Object.keys(withGloss?.headword ?? {}).length).toBeGreaterThan(0);
  });
});
