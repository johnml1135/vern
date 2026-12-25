import { copyFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, it } from "vitest";
import {
  compileQuery,
  type Lexicon,
  morphMatches,
  resolveQuery,
  ServeEngine,
  supportsOp,
  utf8SpansToUtf16,
} from "../../src/index.ts";

// Live integration test on the public tam sample grammar (/home/johnm/work/motif-sample-grammars/grammars/tam/project/tam.fwdata).
// Skipped when PANGLOSS_BIN or VERN_TEST_TAM is unset.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

describe.skipIf(!bin || !tam)(
  "lexiconSearch & featureAbbreviations on tam sample (vern#293)",
  () => {
    async function setup() {
      const dir = mkdtempSync(join(tmpdir(), "vern-tam-lexsearch-"));
      const source = tam as string;
      const copy = join(dir, "tam.fwdata");
      copyFileSync(source, copy);
      try {
        cpSync(join(source, "..", "WritingSystemStore"), join(dir, "WritingSystemStore"), {
          recursive: true,
        });
      } catch {
        // Optional WritingSystemStore
      }
      const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 120_000 });
      const loaded = await engine.loadProject(copy);
      if (!loaded.ok) throw new Error(loaded.error.message);
      return {
        dir,
        copy,
        engine,
        cleanup: async () => {
          await engine.dispose();
          rmSync(dir, { recursive: true, force: true });
        },
      };
    }

    it("exposes featureAbbreviations, handles misspelled Tamil, gloss, feature, slot filter, sense restriction, and <50ms warm latency", async () => {
      const { copy, engine, cleanup } = await setup();
      try {
        expect(supportsOp(engine, "inventory")).toBe(true);
        expect(supportsOp(engine, "lexiconSearch")).toBe(true);

        const inv = await engine.inventory();
        if (!inv.ok) throw new Error(inv.error.message);
        expect(inv.value.featureAbbreviations).toBeDefined();
        expect(inv.value.featureAbbreviations?.standard.length).toBeGreaterThan(90);
        expect(
          inv.value.featureAbbreviations?.grammar.some(
            (g) => g.abbreviation.toLowerCase() === "pst" && g.standard,
          ),
        ).toBe(true);

        // Misspelled Tamil form: 'நடந்து' -> didYouMean 'நடத்து' (1-edit substitution: ந் vs த்).
        // On PanGloss v0.52.0 the 2-edit form 'நடந்த்' returns 0 matches / didYouMean: null.
        const misspelled = await engine.lexiconSearch("நடந்து");
        if (!misspelled.ok) throw new Error(misspelled.error.message);
        expect(misspelled.value.didYouMean).toBe("நடத்து");
        expect(misspelled.value.rows.length).toBeGreaterThan(0);
        expect(misspelled.value.rows[0]?.form).toBe("நடத்து");

        // Partial gloss: 'past'
        const gloss = await engine.lexiconSearch("past");
        if (!gloss.ok) throw new Error(gloss.error.message);
        expect(gloss.value.totalMatched).toBeGreaterThan(0);
        expect(
          gloss.value.rows.some(
            (r) => (r.gloss ?? "").toLowerCase().includes("past") || r.gloss === "PST",
          ),
        ).toBe(true);

        // Feature label: 'vform:inf'
        const feat = await engine.lexiconSearch("vform:inf");
        if (!feat.ok) throw new Error(feat.error.message);
        expect(feat.value.rows.some((r) => r.features?.includes("vform:inf"))).toBe(true);
        const infRow = feat.value.rows.find(
          (r) => r.matchedField === "form" || r.matchedField === "feature",
        );
        if (infRow && infRow.matchedField === "form" && infRow.matchedSpans.length > 0) {
          const u16 = utf8SpansToUtf16(infRow.form, infRow.matchedSpans);
          expect(u16.length).toBeGreaterThan(0);
        }

        // Slot filter: 'medial-tense'
        const slotRes = await engine.lexiconSearch("", { slot: "medial-tense" });
        if (!slotRes.ok) throw new Error(slotRes.error.message);
        expect(slotRes.value.rows.length).toBeGreaterThan(0);
        for (const r of slotRes.value.rows) expect(r.slot).toBe("medial-tense");
        expect(slotRes.value.counts.slot["medial-tense"]).toBe(slotRes.value.totalMatched);

        // Warm keystroke latency budget (median of 3 runs < 50 ms per query)
        const warmQueries = ["ச", "செ", "செல்", "past", "3SG"];
        const timings: { query: string; medianMs: number; samplesMs: number[] }[] = [];
        for (const q of warmQueries) {
          const samples: number[] = [];
          for (let i = 0; i < 3; i++) {
            const t0 = performance.now();
            const r = await engine.lexiconSearch(q, { limit: 50 });
            samples.push(Number((performance.now() - t0).toFixed(2)));
            if (!r.ok) throw new Error(r.error.message);
          }
          const sorted = [...samples].sort((a, b) => a - b);
          const medianMs = sorted[1] ?? samples[0] ?? 0;
          timings.push({ query: q, medianMs, samplesMs: samples });
          expect(
            medianMs,
            `warm lexiconSearch("${q}") median took ${medianMs.toFixed(1)} ms (samples: ${samples.join(", ")})`,
          ).toBeLessThan(50);
        }
        console.log("[tam-lexicon-search] warm timings:", JSON.stringify(timings));

        // One-sense root restriction end-to-end: resolve entry:<entryGuid>:<msaGuid>
        const index = await ProjectIndex.build(copy, {});
        const lexicon: Lexicon = index;
        const sel = await engine.lexiconSearch("செல்");
        if (!sel.ok) throw new Error(sel.error.message);
        const goRoot = sel.value.rows.find((r) => r.kind === "root" && r.gloss === "go");
        expect(goRoot?.entryGuid).toBeTruthy();
        expect(goRoot?.msaGuid).toBeTruthy();
        const resolved = resolveQuery(
          {
            version: "motif.query.v2",
            from: "wordforms",
            where: { morph: `entry:${goRoot?.entryGuid}:${goRoot?.msaGuid}` },
          },
          lexicon,
        );
        expect(resolved.ok).toBe(true);
        if (!resolved.ok) return;
        expect(compileQuery(resolved.value.query).ok).toBe(true);
        const parsed = await engine.analyze("செல்கிறான்", { detail: "full" });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        const match = parsed.value.analyses[0]?.morphs.some((m) =>
          morphMatches(m, { kind: "root", id: goRoot?.entryGuid }, resolved.value.restrict),
        );
        expect(match).toBe(true);
      } finally {
        await cleanup();
      }
    }, 120_000);
  },
);
