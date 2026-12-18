import { copyFileSync, cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ServeEngine } from "../../src/index.ts";

// Integration: the public tam sample grammar (vern-sample.pin.json) with the pinned PanGloss (v0.41.0). Root finder
// proposals read one choice per stem with its ranked `classes`, and the keyboard cost table is accepted (no bad_request).
// VERN_TEST_TAM is a COPY of the sample's project .fwdata; skipped when it or PANGLOSS_BIN is unset.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

// Not words of the grammar (the integration fixture's misspelling, and forms with an unknown stem).
const UNKNOWN = ["தட்டச", "தட்டச்சான்", "தட்டச்சுகிறான்"];

describe.skipIf(!bin || !tam)(
  "stems and the cost table on the tam sample grammar (#295, #301)",
  () => {
    async function load() {
      const dir = mkdtempSync(join(tmpdir(), "vern-tam-stems-"));
      const source = tam as string;
      const copy = join(dir, "tam.fwdata");
      copyFileSync(source, copy);
      try {
        cpSync(join(source, "..", "WritingSystemStore"), join(dir, "WritingSystemStore"), {
          recursive: true,
        });
      } catch {
        // Optional: PanGloss reads the store beside the project when it exists.
      }
      const engine = new ServeEngine({
        command: bin as string,
        readyTimeoutMs: 120_000,
        guess: false,
        stemsBatch: true,
      });
      const loaded = await engine.loadProject(copy);
      if (!loaded.ok) throw new Error(loaded.error.message);
      return engine;
    }

    it("answers one choice per stem, each with its ranked classes, and asks for no limit when none is given", async () => {
      const engine = await load();
      try {
        for (const limit of [5, undefined]) {
          const r = await engine.stems(UNKNOWN, {
            timeoutMs: 10_000,
            ...(limit === undefined ? {} : { limit }),
          });
          expect(r.ok ? "ok" : `${r.error.code}: ${r.error.message}`).toBe("ok");
          if (!r.ok) continue;
          const choices = r.value.results.flatMap((w) => w.choices);
          expect(choices.length).toBeGreaterThan(0);
          for (const w of r.value.results) {
            if (limit !== undefined) expect(w.choices.length).toBeLessThanOrEqual(limit);
            const stems = w.choices.map((c) => c.stem.normalize("NFC"));
            expect(new Set(stems).size, `${w.word}: one choice per stem`).toBe(stems.length);
          }
          for (const c of choices) {
            expect(c.classes.length).toBeGreaterThan(0);
            expect(new Set(c.classes.map((k) => k.id)).size).toBe(c.classes.length);
            expect(c.classes.every((k) => /^sig_[0-9a-f]{64}$/.test(k.id))).toBe(true);
            // v0.41.0 (#1262): every class names itself for a person, with at most three sample roots, never an id.
            for (const k of c.classes) {
              const info = c.info[k.id];
              expect(info?.name, `a name for ${k.id}`).toBeTruthy();
              expect(info?.name).not.toMatch(/sig_/);
              expect(info?.sampleRoots.length).toBeLessThanOrEqual(3);
            }
          }
        }
      } finally {
        await engine.dispose();
      }
    }, 120_000);

    it("accepts the keyboard cost table PanGloss builds on suggest (no bad_request)", async () => {
      const engine = await load();
      try {
        const kb = await engine.keyboardCostTable({ layout: "fr-windows" });
        if (!kb.ok) throw new Error(`${kb.error.code}: ${kb.error.message}`);
        const r = await engine.suggest("தட்டச", {
          costTable: kb.value.costTable,
          maxSuggestions: 5,
        });
        expect(r.ok ? "ok" : `${r.error.code}: ${r.error.message}`).toBe("ok");
      } finally {
        await engine.dispose();
      }
    }, 120_000);
  },
);
