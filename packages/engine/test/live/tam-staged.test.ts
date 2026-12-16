import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ServeEngine, SpellEngine, type SuggestLookup } from "../../src/index.ts";

// Integration: staged suggest (#447, PanGloss #1326) on the public tam sample grammar with the pinned PanGloss. A word
// of six Tamil letters with no near neighbour keeps the search busy to PanGloss's own deadline, so the first answer
// (`partial`, stage 1, `stopReason: "stage"`) comes at `firstAnswerMs` and the final one is stopped at `timeoutMs`.
// VERN_TEST_TAM is a COPY of the sample's project .fwdata; skipped when it or PANGLOSS_BIN is unset.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;
const SLOW = "கககககக";

describe.skipIf(!bin || !tam)("staged suggest on the tam sample grammar (#447)", () => {
  it("sends a first answer at the recommended time, then a stopped final answer that PanGloss does not keep", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-tam-staged-"));
    const copy = join(dir, "tam.fwdata");
    copyFileSync(tam as string, copy);
    const engine = new ServeEngine({
      command: bin as string,
      readyTimeoutMs: 120_000,
      guess: false,
    });
    try {
      const loaded = await engine.loadProject(copy);
      if (!loaded.ok) throw new Error(loaded.error.message);
      expect(engine.state).toMatchObject({
        suggestStaging: { firstAnswerMs: 1000, timeoutMs: 3000 },
      });
      // PanGloss builds the screen in the background; until it is built the search is capped at edit 1 and ends early.
      let built = false;
      const until = Date.now() + 90_000;
      while (!built && Date.now() < until) {
        const r = await engine.suggest("கதைx", { maxSuggestions: 10, timeoutMs: 3000 });
        built = r.ok && r.value.screen === "used";
        if (!built) await new Promise((ok) => setTimeout(ok, 500));
      }
      if (!built) throw new Error("screen not built after 90 s");
      const spell = new SpellEngine(engine);
      const partials: SuggestLookup[] = [];
      const t = performance.now();
      const final = await spell.suggestions(SLOW, undefined, undefined, (l) => partials.push(l));
      const took = performance.now() - t;
      expect(partials).toHaveLength(1);
      expect(partials[0]).toMatchObject({
        kind: "ok",
        stillLooking: true,
        outcome: { complete: false, stopReason: "stage" },
      });
      expect(final).toMatchObject({
        kind: "ok",
        outcome: { complete: false, stopReason: "deadline" },
      });
      expect(final).not.toHaveProperty("stillLooking");
      expect(took).toBeGreaterThan(2500);
      // This last block checks the pinned PanGloss, not vern: flip it when PanGloss starts keeping stopped answers.
      // A stopped answer is not kept: the same word asked again searches again and is staged again.
      const again: SuggestLookup[] = [];
      const t2 = performance.now();
      await spell.suggestions(SLOW, undefined, undefined, (l) => again.push(l));
      expect(performance.now() - t2).toBeGreaterThan(2500);
      expect(again).toHaveLength(1);
    } finally {
      await engine.dispose();
    }
  }, 240_000); // load (up to 120 s) + the screen wait (up to 90 s) + two 3 s searches
});
