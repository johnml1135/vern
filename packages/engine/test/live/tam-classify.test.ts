import { copyFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ServeEngine, SpellEngine } from "../../src/index.ts";

// Integration (vern#524): the pinned PanGloss's `classify` on the public tam sample grammar. It answers what the Words
// view builds on: a whole English word is `other-script` (the same word `check` calls `other-script`), a word with no
// letter is `incomplete` (the Words view's undecided group), a Tamil word the grammar does not hold is rejected without being another language, the
// summary adds up, and an aborted request is `cancelled`. VERN_TEST_TAM is a COPY of the sample's project .fwdata;
// skipped when it or PANGLOSS_BIN is unset.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

// Not words of the grammar (the integration fixture's misspelling, and forms with an unknown stem).
const UNKNOWN = ["தட்டச", "தட்டச்சான்", "தட்டச்சுகிறான்"];
const ENGLISH = ["house", "Table"];

describe.skipIf(!bin || !tam)("classify on the tam sample grammar (#524)", () => {
  const dir = mkdtempSync(join(tmpdir(), "vern-tam-classify-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function load() {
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
    });
    const loaded = await engine.loadProject(copy);
    if (!loaded.ok) throw new Error(loaded.error.message);
    return engine;
  }

  it("buckets English as other-script like check does, rejects unknown Tamil, totals the summary and carries the stamp", async () => {
    const engine = await load();
    try {
      expect(engine.state).toMatchObject({ kind: "ready" });
      const words = [...ENGLISH, ...UNKNOWN, "123", "!!!"];
      const r = await engine.classify(words, { includeSummary: true });
      if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
      expect(r.value.complete).toBe(true);
      expect(r.value.results).toHaveLength(words.length);
      expect(r.value.inputsStamp).toMatch(/^[0-9a-f]{64}$/);
      const bucketOf = (w: string) => r.value.results[words.indexOf(w)]?.bucket;
      for (const w of ENGLISH) expect(bucketOf(w), w).toBe("other-script");
      for (const w of UNKNOWN)
        expect(["unknown", "likely-typo", "out-of-inventory"]).toContain(bucketOf(w));
      // No letter: a non-word by the shipped default text policy (PanGloss#1528).
      for (const w of ["123", "!!!"]) expect(bucketOf(w), w).toBe("non-word");

      // The same words under `check`: the script verdict is the same one.
      const checked = await engine.check(words);
      if (!checked.ok) throw new Error(checked.error.message);
      for (const w of ENGLISH)
        expect(checked.value[words.indexOf(w)]?.status, w).toBe("other-script");

      const s = r.value.summary;
      expect(s?.totalTokens).toBe(words.length);
      expect(s?.processedTypes).toBe(words.length);
      expect(s?.buckets.reduce((n, b) => n + b.tokens, 0)).toBe(words.length);
      // The stamp is the one `ready` named: nothing moved between the two requests.
      expect(engine.state.kind === "ready" && engine.state.inputsStamp).toBe(r.value.inputsStamp);
    } finally {
      await engine.dispose?.();
    }
  }, 180_000);

  it("SpellEngine.classify batches the words and keeps one stamp; an aborted request is cancelled", async () => {
    const engine = await load();
    try {
      const spell = new SpellEngine(engine, { batchSize: 2 });
      const r = await spell.classify([...ENGLISH, ...UNKNOWN], undefined, undefined, "background");
      if (!r.ok) throw new Error(r.error.message);
      expect(r.value.results.size).toBe(ENGLISH.length + UNKNOWN.length);
      expect(r.value.inputsStamp).toMatch(/^[0-9a-f]{64}$/);
      expect(r.value.results.get("house")?.bucket).toBe("other-script");

      const ac = new AbortController();
      ac.abort();
      expect(await spell.classify(["house"], ac.signal)).toMatchObject({
        ok: false,
        error: { code: "cancelled" },
      });
    } finally {
      await engine.dispose?.();
    }
  }, 180_000);
});
