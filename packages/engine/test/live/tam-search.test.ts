import { appendFileSync, copyFileSync, cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectIndex } from "@vern/fieldworks";
import { describe, expect, it } from "vitest";
import {
  exportSearch,
  type FileCandidate,
  type Lexicon,
  ServeEngine,
  type StreamProgress,
  searchWorkspaceStream,
  vernacularFilter,
  type WorkspaceHit,
} from "../../src/index.ts";

// Integration: the public tam sample grammar (vern-sample.pin.json, fetched by scripts/fetch-sample.mjs, which calls `ensureTamSample` in packages/vscode/test/fixtures/tam-sample.ts; the engine project cannot import it, tsc's rootDir) with the
// pinned PanGloss. VERN_TEST_TAM is a COPY of the sample's project .fwdata; skipped when it or PANGLOSS_BIN is unset.
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

const GO = "செல்";
const AN = "ான்";

describe.skipIf(!bin || !tam)("search on the tam sample grammar (#221, #220, #227)", () => {
  async function setup() {
    // A private copy (the project directory), so nothing under the sample's folder is written.
    const dir = mkdtempSync(join(tmpdir(), "vern-tam-"));
    const source = tam as string;
    const copy = join(dir, "tam.fwdata");
    copyFileSync(source, copy);
    const ws = join(source, "..", "WritingSystemStore");
    try {
      cpSync(ws, join(dir, "WritingSystemStore"), { recursive: true });
    } catch {
      // The store is optional for the index; PanGloss reads the one beside the project when it exists.
    }
    const engine = new ServeEngine({ command: bin as string, readyTimeoutMs: 120_000 });
    const loaded = await engine.loadProject(copy);
    if (!loaded.ok) throw new Error(loaded.error.message);
    const index = await ProjectIndex.build(copy, {});
    const lexicon: Lexicon = index;
    // The entry for செல் and the MSA of the suffix ான், found through the project, not hard-coded.
    const sample = await engine.analyze(`${GO}கிறான்`, { detail: "full" });
    if (!sample.ok) throw new Error(sample.error.message);
    const morphs = sample.value.analyses[0]?.morphs ?? [];
    const root = morphs.find((m) => m.headword === GO);
    const suffix = morphs.find((m) => m.form === AN);
    if (!root || !suffix)
      throw new Error(
        "the sample grammar has no reading of செல்கிறான் with the root செல் and the suffix ான்",
      );
    return { engine, lexicon, root: root.entryId, suffixMsa: suffix.msaId };
  }

  /** The stems of the project with the suffix combinations the grammar parses: a corpus of tens of thousands of words. */
  function corpusOf(index: Lexicon & ProjectIndex): FileCandidate[] {
    const stems = [
      ...new Set(
        index.entryIds().flatMap((id) => {
          const e = index.entry(id);
          return Object.values(e?.lexemeForm ?? {}).filter((f) => /^[஀-௿]+$/.test(f));
        }),
      ),
    ];
    const endings = ["கிறான்", "கிறார்கள்", "ான்", "ார்கள்", "த", "ினான்", "வான்", "ுகிறேன்", "ும்", "ாள்"];
    const words = stems.flatMap((s) => endings.map((e) => s + e));
    const files: FileCandidate[] = [];
    for (let i = 0; i < words.length; i += 100) {
      const text = `${words.slice(i, i + 100).join(" ")}\n`;
      files.push({ path: `corpus/c${i / 100}.txt`, size: text.length, read: () => text });
    }
    return files;
  }

  it("finds the root's known forms, and the suffix's, with hits visible before the end", async () => {
    const { engine, lexicon, root, suffixMsa } = await setup();
    try {
      const vern = vernacularFilter(["ta"], () => ({ default: "ta" }));
      const files = corpusOf(lexicon as Lexicon & ProjectIndex);
      expect(files.length).toBeGreaterThan(100); // thousands of words, not a toy

      for (const [name, objects, expected] of [
        ["root", { morph: `entry:${root}` }, [`${GO}கிறான்`, `${GO}கிறார்கள்`, `${GO}வான்`]],
        ["suffix", { morph: `msa:${suffixMsa}` }, [`${GO}கிறான்`, `${GO}வான்`]],
      ] as const) {
        const query = { version: "motif.query.v2", from: "wordforms", where: objects };
        const confirming: NonNullable<StreamProgress["confirming"]>[] = [];
        const partialConfirmed: number[] = [];
        const t0 = Date.now();
        const r = await searchWorkspaceStream({ engine, lexicon }, query, files, {
          vernacular: vern,
          partialMs: 0,
          onProgress: (p) => p.confirming && confirming.push(p.confirming),
          onPartial: (o) => partialConfirmed.push(o.counts.confirmed),
        });
        if (!r.ok) throw new Error(r.error.message);
        const forms = new Map<string, WorkspaceHit>(r.value.hits.map((h) => [h.wordform, h]));
        const line = `${name}: ${r.value.coverage.words.searched} words, ${r.value.confirm.survivors} survivors, ${r.value.counts.confirmed} confirmed in ${Date.now() - t0} ms\n`;
        // Timings for the PR; VERN_TEST_LOG names a file to append them to.
        if (process.env.VERN_TEST_LOG) appendFileSync(process.env.VERN_TEST_LOG, line);
        for (const w of expected) expect(forms.get(w)?.answer, `${name}: ${w}`).toBe("confirmed");
        // The whole corpus was searched, not a first slice.
        expect(r.value.coverage.words.searched).toBe(r.value.coverage.words.total);
        expect(r.value.coverage.words.searched).toBeGreaterThan(20_000);
        // Parsing was reported and every survivor was parsed.
        expect(confirming.at(-1)).toEqual({
          done: r.value.confirm.survivors,
          total: r.value.confirm.survivors,
        });
        // Hits appeared before the end: a partial already counted confirmed words while parsing went on.
        expect(r.value.counts.confirmed).toBeGreaterThan(0);
        expect(partialConfirmed.some((n) => n > 0 && n < r.value.counts.confirmed)).toBe(true);
        // The export has a row per listed hit and says what it covered.
        const tsv = exportSearch(r.value, "tsv").trimEnd().split("\n");
        expect(tsv[0]).toMatch(/^# Searched [\d,]+ of [\d,]+ words/);
        expect(tsv).toHaveLength(2 + r.value.hits.length);
      }
    } finally {
      await engine.dispose();
    }
  }, 900_000);
});
