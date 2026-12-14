import { copyFileSync, cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, it } from "vitest";
import {
  compileQuery,
  confirmWord,
  type Lexicon,
  resolveQuery,
  type ScreenObject,
  ServeEngine,
  screenMorphemes,
} from "../../src/index.ts";

// Parity (#284): the search settles a survivor with the untraced parse (`readings`) and traces only the rows it
// shows, so a hit is only as right as the untraced match. This replays untraced and traced confirmation on the
// public tam sample grammar with the pinned PanGloss: for >= 10 queries and >= 400 survivors, a word is confirmed
// untraced exactly when its trace holds an analysis that uses the queried object. VERN_TEST_TAM is a COPY of the
// sample's project .fwdata; skipped when it or PANGLOSS_BIN is unset.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

const ENDINGS = ["கிறான்", "கிறார்கள்", "ான்", "ார்கள்", "த", "ினான்", "வான்", "ுகிறேன்", "ும்", "ாள்"];
const MIN_QUERIES = 10;
const MIN_WORDS = 400;

describe.skipIf(!bin || !tam)("untraced and traced confirm agree on the tam sample (#284)", () => {
  it("agree for 10 or more queries over 400 or more words", async () => {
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
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 120_000 });
    try {
      const loaded = await engine.loadProject(copy);
      if (!loaded.ok) throw new Error(loaded.error.message);
      const index = await ProjectIndex.build(copy, {});
      const lexicon: Lexicon = index;
      const stems = [
        ...new Set(
          index.entryIds().flatMap((id) => {
            const e = index.entry(id);
            return Object.values(e?.lexemeForm ?? {}).filter((f) => /^[஀-௿]+$/.test(f));
          }),
        ),
      ];
      // A quarter of the generated words keeps the run short; every query still screens a few thousand.
      const words = stems.flatMap((s) => ENDINGS.map((e) => s + e)).filter((_, i) => i % 4 === 0);
      expect(words.length).toBeGreaterThan(1500);

      // Queries from what the grammar itself parses: the root and every suffix of a few real words.
      const queries = new Map<string, unknown>();
      for (const w of words.filter((_, i) => i % 97 === 0)) {
        const r = await engine.analyze(w, { detail: "full" });
        if (!r.ok) continue;
        for (const m of r.value.analyses[0]?.morphs ?? []) {
          queries.set(`entry:${m.entryId}`, { morph: `entry:${m.entryId}` });
          if (m.msaId) queries.set(`msa:${m.msaId}`, { morph: `msa:${m.msaId}` });
        }
        if (queries.size >= 24) break;
      }
      expect(queries.size).toBeGreaterThanOrEqual(MIN_QUERIES);

      let ran = 0;
      let checked = 0;
      const disagreements: string[] = [];
      for (const [name, where] of queries) {
        if (ran >= 14 && checked >= MIN_WORDS) break;
        const query = { version: "motif.query.v2", from: "wordforms", where };
        const resolved = resolveQuery(query, lexicon);
        if (!resolved.ok) continue;
        const compiled = compileQuery(resolved.value.query);
        if (!compiled.ok) continue;
        const objects: ScreenObject[] = compiled.value;
        const screened = await screenMorphemes({ engine }, resolved.value.query, words);
        if (!screened.ok) continue;
        const survivors = screened.value.rows
          .filter((r) => r.answer !== "no")
          .map((r) => r.wordform);
        // Every 2nd survivor, at most 60 a query: a spread of the grammar's words, not the first slice.
        const sample = survivors.filter((_, i) => i % 2 === 0).slice(0, 60);
        if (sample.length === 0) continue;
        ran++;
        for (const w of sample) {
          const opts = { restrict: resolved.value.restrict };
          const deps = { engine, lexicon };
          const fast = await confirmWord(deps, objects, w, { ...opts, trace: false });
          const full = await confirmWord(deps, objects, w, { ...opts, trace: true });
          if (!fast.ok || !full.ok) throw new Error(`${name} ${w}: a confirm failed`);
          checked++;
          const a = fast.value.kind;
          const b = full.value.kind;
          // Untraced `used` is traced `used` with at least one analysis that uses the object.
          const tracedUsed = b === "used" && full.value.analyses.length > 0;
          const agree = a === "used" ? tracedUsed : a === b;
          if (!agree) disagreements.push(`${name} ${w}: untraced ${a}, traced ${b}`);
        }
      }
      expect(ran).toBeGreaterThanOrEqual(MIN_QUERIES);
      expect(checked).toBeGreaterThanOrEqual(MIN_WORDS);
      expect(disagreements).toEqual([]);
    } finally {
      await engine.dispose();
    }
  }, 600_000);
});
