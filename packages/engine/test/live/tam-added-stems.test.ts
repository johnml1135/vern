// Search with an Added stem on the real PanGloss and the public tam sample (vern#592, PanGloss#1582): an affix search
// lists the stem's inflected forms, a search for the stem lists every word built on it, and the reading names it.
// VERN_TEST_TAM is a COPY of the sample's project .fwdata; skipped when it or PANGLOSS_BIN is unset.
import { copyFileSync, cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, it } from "vitest";
import {
  addedStemIds,
  addRoot,
  CachingEngine,
  emptyDocument,
  ServeEngine,
  searchFiles,
  traceHits,
} from "../../src/index.ts";

const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

// Made up, so the sample cannot hold it: the stem, its accusative and its dative.
const STEM = "ஞொகி";
const ACC = `${STEM}யை`;
const DAT = `${STEM}க்கு`;
/** The MSA of the accusative suffix யை in tam.fwdata; மரத்தை takes another accusative, so is not listed. */
const ACC_MSA = "01a139df-93fd-55ba-e4e1-624787ccc0d2";
const WORDS = [STEM, ACC, DAT, "மரத்தை", "செல்கிறான்"];

describe.skipIf(!bin || !tam)("Search with an Added stem on the tam sample (#592)", () => {
  it("finds its forms by an affix and by the stem itself", { timeout: 300_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-tam-stem-"));
    const copy = join(dir, "tam.fwdata");
    copyFileSync(tam as string, copy);
    const store = join(tam as string, "..", "WritingSystemStore");
    if (existsSync(store)) cpSync(store, join(dir, "WritingSystemStore"), { recursive: true });
    const engine = new CachingEngine(
      new ServeEngine({ command: bin as string, readyTimeoutMs: 120_000 }),
    );
    try {
      const loaded = await engine.loadProject(copy);
      if (!loaded.ok) throw new Error(loaded.error.message);
      const lexicon = await ProjectIndex.build(copy, {});
      const inv = await engine.inventory();
      if (!inv.ok) throw new Error(inv.error.message);
      const noun = inv.value.stemClasses?.find((c) => c.pos?.label === "n");
      if (!noun) throw new Error("the sample has no noun class");
      const { info: _, properNoun: __, ...signature } = noun;
      const added = addRoot(emptyDocument("tam", "", "en"), {
        stem: STEM,
        gloss: "zzprobe",
        signatures: [signature],
      });
      if (!added.ok) throw new Error(added.error.message);
      const sent = await engine.lexicon(added.value.document);
      if (!sent.ok) throw new Error(sent.error.message);

      const files = [{ path: "a.txt", text: WORDS.join(" "), languageId: "plaintext" }];
      const addedStems = addedStemIds(added.value.document);
      const confirmed = async (morph: string) => {
        const found = await searchFiles(
          { engine, lexicon, addedStems },
          { version: "motif.query.v2", from: "wordforms", where: { morph } },
          files,
        );
        if (!found.ok) throw new Error(found.error.message);
        const hits = found.value.hits.filter((h) => h.answer === "confirmed");
        return {
          hits,
          words: hits.map((h) => h.wordform).sort(),
          confirm: found.value.confirm,
        };
      };

      const byAffix = await confirmed(`msa:${ACC_MSA}`);
      expect(byAffix.words).toEqual([ACC]);
      // PanGloss #1582 supplied-root cascade overlay screens out non-matching words instead of sending all to parse.
      expect(byAffix.confirm.survivors).toBeLessThan(WORDS.length);

      // By word class and by gloss, lexiconSuppliedRoots (#1688) includes the Added stem (vern#707).
      const byClass = await confirmed("root.class:n");
      expect(byClass.words).toEqual([STEM, ACC, DAT, "மரத்தை"].sort());
      expect(byClass.confirm.survivors).toBeLessThan(WORDS.length);

      const byGloss = await confirmed("zzprobe");
      expect(byGloss.words).toEqual([STEM, ACC, DAT].sort());
      expect(byGloss.confirm.survivors).toBeLessThan(WORDS.length);

      const classHit = byClass.hits.find((h) => h.wordform === ACC);
      if (!classHit) throw new Error("no accusative hit from root.class:n");
      const classTraced = await traceHits(
        async () => ({ ok: true, value: { engine, lexicon, addedStems } }),
        {
          version: "motif.query.v2",
          from: "wordforms",
          where: { morph: "root.class:n" },
        },
        [classHit],
      );
      expect(classTraced.ok).toBe(true);
      expect(classHit.analyses[0]?.morphs.map((m) => [m.headword, m.gloss])).toEqual([
        [STEM, "zzprobe"],
        ["யை", "ACC"],
      ]);

      const stem = await confirmed(`entry:${added.value.entry.id}`);
      expect(stem.words).toEqual([STEM, ACC, DAT].sort());
      expect(stem.confirm.survivors).toBeLessThan(WORDS.length);

      const hit = stem.hits.find((h) => h.wordform === ACC);
      if (!hit) throw new Error("no accusative hit");
      const traced = await traceHits(
        async () => ({ ok: true, value: { engine, lexicon } }),
        {
          version: "motif.query.v2",
          from: "wordforms",
          where: { morph: `entry:${added.value.entry.id}` },
        },
        [hit],
      );
      expect(traced.ok).toBe(true);
      expect(hit.analyses[0]?.morphs.map((m) => [m.headword, m.gloss])).toEqual([
        [STEM, "zzprobe"],
        ["யை", "ACC"],
      ]);
    } finally {
      await engine.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
