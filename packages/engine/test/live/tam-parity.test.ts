import { copyFileSync, cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, it } from "vitest";
import {
  CachingEngine,
  compileQuery,
  confirmWord,
  type ScreenObject,
  ServeEngine,
  traceWord,
} from "../../src/index.ts";

// Parity (#284): the search settles a word with the untraced parse (`readings`) and traces only the rows it shows, so
// the two must agree on whether a word uses an object. PanGloss makes the two parses; vern reads and matches each its
// own way (`readingUses`, `morphMatches`). A few words of the public tam sample, every object any of them uses against
// every word, both directions. VERN_TEST_TAM is a COPY of the sample's project .fwdata; skipped when it or
// PANGLOSS_BIN is unset.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

// Several roots and suffixes, and the root செல் in both its forms (செல், சென்).
const WORDS = [
  "செல்கிறான்",
  "செல்கிறார்கள்",
  "செல்வான்",
  "செல்வாள்",
  "சென்றான்",
  "சென்றாள்",
  "வருவான்",
  "பார்த்தான்",
  "நடந்தான்",
  "ஆடினான்",
];

describe.skipIf(!bin || !tam)("untraced and traced confirm agree on the tam sample (#284)", () => {
  it("agree for every object against every word", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-tam-parity-"));
    const source = tam as string;
    const copy = join(dir, "tam.fwdata");
    copyFileSync(source, copy);
    try {
      cpSync(join(source, "..", "WritingSystemStore"), join(dir, "WritingSystemStore"), {
        recursive: true,
      });
    } catch {
      // Optional for the index.
    }
    // Cached, so each word is traced once; `readings` are never cached.
    const engine = new CachingEngine(
      new ServeEngine({ command: bin as string, readyTimeoutMs: 120_000 }),
    );
    try {
      const loaded = await engine.loadProject(copy);
      if (!loaded.ok) throw new Error(loaded.error.message);
      const deps = { engine, lexicon: await ProjectIndex.build(copy, {}) };

      const marks = new Set<string>();
      for (const w of WORDS) {
        const r = await engine.analyze(w, { detail: "full", lane: "background" });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.value.analyses.length, w).toBeGreaterThan(0);
        for (const m of r.value.analyses.flatMap((a) => a.morphs)) {
          marks.add(`entry:${m.entryId}`);
          if (m.msaId) marks.add(`msa:${m.msaId}`);
        }
      }
      const objects: ScreenObject[] = [];
      for (const morph of marks) {
        const q = compileQuery({ version: "motif.query.v2", from: "wordforms", where: { morph } });
        if (!q.ok) throw new Error(q.error.message);
        objects.push(...q.value);
      }

      let used = 0;
      let unused = 0;
      const disagreements: string[] = [];
      for (const o of objects) {
        for (const w of WORDS) {
          const fast = await confirmWord(deps, [o], w, { trace: false });
          const full = await traceWord(deps, [o], w);
          if (!fast.ok || !full.ok) throw new Error(`${o.kind} ${o.id} ${w}: a confirm failed`);
          const traced = full.value.length > 0 ? "used" : "no";
          if (fast.value.kind !== traced)
            disagreements.push(
              `${o.kind} ${o.id} ${w}: untraced ${fast.value.kind}, traced ${traced}`,
            );
          else if (traced === "used") used++;
          else unused++;
        }
      }
      expect(disagreements).toEqual([]);
      // Not vacuous: both answers came up many times.
      expect(used).toBeGreaterThan(20);
      expect(unused).toBeGreaterThan(20);
    } finally {
      await engine.dispose();
    }
  }, 120_000);
});
