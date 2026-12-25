import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CachingEngine } from "../src/caching-engine.ts";
import type { PanGlossEngine } from "../src/engine.ts";
import { FakeEngine } from "../src/fake-engine.ts";
import { parseTranscript } from "../src/fake-pangloss.ts";
import { mapLexiconSuppliedRoots } from "../src/lexicon-supplied-roots.ts";
import { EnginePool } from "../src/pool.ts";
import type { LexiconDocument } from "../src/roots/types.ts";
import { mapScreen } from "../src/screen.ts";
import { ServeClient, ServeError, type ServeResult } from "../src/serve-client.ts";
import { ServeEngine } from "../src/serve-engine.ts";
import { mapStems } from "../src/stems.ts";
import type { WordAnalysis } from "../src/types.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}.transcript.jsonl`, import.meta.url));

const engine = () =>
  new ServeEngine({ command: process.execPath, prefixArgs: [fake], stemsBatch: true });

const sigVerb = {
  id: "sig_279f08c82faadd321a35e00acece0bc36d4ed86d6f680acb7306d64331d1d36b",
  pos: { id: "b75d6eba-6b53-419a-887f-25ef29fca1b5", label: "v" },
  features: [
    {
      feature: { id: "__pos__", label: "partsOfSpeech" },
      value: { symbolic: [{ id: "b75d6eba-6b53-419a-887f-25ef29fca1b5", label: "v" }] },
    },
  ],
  mpr: [],
  canonicalEncoding:
    '{"pos":"b75d6eba-6b53-419a-887f-25ef29fca1b5","features":[{"id":"__pos__","symbolic":["b75d6eba-6b53-419a-887f-25ef29fca1b5"]}],"mpr":[]}',
  entryCount: 2,
};

const suppliedDoc: LexiconDocument = {
  schemaVersion: 2,
  grammarName: "w",
  sourceGrammarFingerprint: "",
  glossLanguage: "en",
  signatures: [sigVerb],
  entries: [
    {
      id: "pgl_AAAAAAAAAAAAAAAAAAAAAA",
      stem: "ga",
      gloss: "root",
      signatures: [sigVerb.id],
      dateCreated: "2026-12-08 10:00:00.000",
      dateModified: "2026-12-08 10:00:00.000",
      authority: "supplied",
      state: "active",
    },
    {
      id: "pgl_AAAAAAAAAAAAAAAAAAAAAQ",
      stem: "ba",
      gloss: "go",
      signatures: [sigVerb.id],
      dateCreated: "2026-12-08 10:00:00.000",
      dateModified: "2026-12-08 10:00:00.000",
      authority: "supplied",
      state: "active",
    },
  ],
};

describe("PanGloss v0.53.0 #1584 parse casePolicy + form", () => {
  it("replays recorded v0.53.0 parse-case-policy transcript across light, traceDetails, and analyses", async () => {
    const e = engine();
    try {
      expect(await e.loadProject(fixture("parse-case-policy"))).toEqual({
        ok: true,
        value: undefined,
      });

      const lower = await e.analyze("Ga", { detail: "light", casePolicy: "written-then-lower" });
      expect(lower.ok && lower.value.form).toBe("lowercase");
      expect(lower.ok && lower.value.status).toBe("ok");

      const exact = await e.analyze("ga", { detail: "light", casePolicy: "exact" });
      expect(exact.ok && exact.value.form).toBe("written");
      expect(exact.ok && exact.value.status).toBe("ok");

      const full = await e.analyze("Taga", { detail: "full", casePolicy: "written-then-lower" });
      expect(full.ok && full.value.form).toBe("lowercase");
      expect(full.ok && full.value.analyses.length).toBeGreaterThan(0);

      const rd = await e.readings("Taga", { casePolicy: "written-then-lower" });
      expect(rd.ok && rd.value.form).toBe("lowercase");
      expect(rd.ok && rd.value.readings.length).toBeGreaterThan(0);

      const miss = await e.analyze("Taga", { detail: "light", casePolicy: "exact" });
      expect(miss.ok && miss.value.form).toBe("written");
      expect(miss.ok && miss.value.status).not.toBe("ok");
    } finally {
      await e.dispose();
    }
  });

  it("keys CachingEngine.analyze by casePolicy so exact and written-then-lower never collide", async () => {
    const analysis: WordAnalysis = {
      word: "ga",
      detail: "full",
      status: "ok",
      analyses: [],
      signature: "+|ga",
      capped: false,
      guessed: false,
      workSteps: 10,
      elapsedMs: 1,
    };
    const inner = new FakeEngine({ analyses: { ga: analysis }, known: ["ga"] });
    const cached = new CachingEngine(inner);
    await cached.loadProject("/fake");
    // FakeEngine has no grammarId so wrap a tiny stub with a cacheable grammarId to exercise cache hits.
    const calls: (string | undefined)[] = [];
    const stub: PanGlossEngine = {
      state: {
        kind: "ready",
        project: "/p",
        loadMs: 0,
        grammar: { grammarId: "pg1:a:b:0.53.0+1", cacheable: true },
      },
      onStateChange: () => () => {},
      loadProject: () => inner.loadProject("/fake"),
      analyze: (w, opts) => {
        calls.push(opts?.casePolicy);
        return inner.analyze(w, opts);
      },
      readings: (w, opts) => inner.readings(w, opts),
      screen: (o, w, opts) => inner.screen(o, w, opts),
      segment: (req, opts) => inner.segment(req, opts),
      check: (w, opts) => inner.check(w, opts),
      suggest: (w, opts) => inner.suggest(w, opts),
      stems: (w, opts) => inner.stems(w, opts),
      stemPreview: (w, s, c, opts) => inner.stemPreview(w, s, c, opts),
      inventory: (opts) => inner.inventory(opts),
      lexicon: (d, opts) => inner.lexicon(d, opts),
      dispose: () => inner.dispose(),
    };
    const c2 = new CachingEngine(stub);
    const undef = await c2.analyze("Ga");
    const a1 = await c2.analyze("Ga", { casePolicy: "exact" });
    const a2 = await c2.analyze("Ga", { casePolicy: "written-then-lower" });
    const a3 = await c2.analyze("Ga", { casePolicy: "written-then-lower" });
    const a4 = await c2.analyze("Ga");
    expect(undef.ok && undef.value.form).toBeUndefined();
    expect(undef.ok && undef.value.status).toBe("no-parse");
    expect(a1.ok && a1.value.form).toBe("written");
    expect(a1.ok && a1.value.status).toBe("no-parse");
    expect(a2.ok && a2.value.form).toBe("lowercase");
    expect(a2.ok && a2.value.status).toBe("ok");
    expect(a3.ok && a3.value.form).toBe("lowercase");
    expect(a4.ok && a4.value.form).toBeUndefined();
    expect(c2.peek("Ga")?.form).toBeUndefined();
    expect(c2.peek("Ga", "full", "exact")?.form).toBe("written");
    expect(c2.peek("Ga", "full", "written-then-lower")?.form).toBe("lowercase");
    expect(calls).toEqual([undefined, "exact", "written-then-lower"]);
  });
});

describe("PanGloss v0.53.0 #1586 structured line and column on refused docs", () => {
  it("replays recorded v0.53.0 error-locations transcript for wordLists, textPolicy, and suggestWeights", async () => {
    const e = engine();
    try {
      expect(await e.loadProject(fixture("error-locations"))).toEqual({
        ok: true,
        value: undefined,
      });

      const wl = await e.wordLists({ document: 'format = "pangloss-word-lists/v2"\nbad = [\n' });
      expect(wl.ok).toBe(false);
      if (!wl.ok) {
        expect(wl.error.code).toBe("bad_request");
        expect(wl.error.line).toBe(2);
        expect(wl.error.column).toBe(8);
      }

      const tp = await e.textPolicy({
        mode: "set",
        document: 'format = "pangloss-text-policy/v1"\n\n[non_word_rules]\nurl = true\n',
      });
      expect(tp.ok).toBe(false);
      if (!tp.ok) {
        expect(tp.error.code).toBe("bad_request");
        expect(tp.error.line).toBe(4);
        expect(tp.error.column).toBe(1);
      }
    } finally {
      await e.dispose();
    }

    const client = new ServeClient({
      command: process.execPath,
      args: [fake, fixture("error-locations")],
    });
    try {
      await client.start();
      const wlErr = await client
        .request("wordLists", { document: 'format = "pangloss-word-lists/v2"\nbad = [\n' })
        .then(
          () => undefined,
          (ex: unknown) => ex,
        );
      expect(wlErr).toBeInstanceOf(ServeError);
      expect(wlErr).toMatchObject({ code: "bad_request", line: 2, column: 8 });
      const tpErr = await client
        .request("textPolicy", {
          mode: "set",
          document: 'format = "pangloss-text-policy/v1"\n\n[non_word_rules]\nurl = true\n',
        })
        .then(
          () => undefined,
          (ex: unknown) => ex,
        );
      expect(tpErr).toBeInstanceOf(ServeError);
      expect(tpErr).toMatchObject({ code: "bad_request", line: 4, column: 1 });
    } finally {
      await client.dispose();
    }
    const { entries } = parseTranscript(readFileSync(fixture("error-locations"), "utf8"));
    const suggest = entries.find((x) => (x.request as { op: string }).op === "suggest");
    expect(suggest?.response).toMatchObject({
      type: "error",
      code: "bad_request",
      line: 2,
      column: 8,
    });
  });

  it("surfaces 1-based Unicode scalar line and column from FakeEngine on invalid TOML including astral chars", async () => {
    const f = new FakeEngine({ analyses: {}, known: [] });
    await f.loadProject("/fake");
    const wl = await f.wordLists({ document: 'format = "pangloss-word-lists/v2"\nbad = [\n' });
    expect(wl.ok).toBe(false);
    if (!wl.ok) {
      expect(wl.error.line).toBeGreaterThanOrEqual(1);
      expect(wl.error.column).toBeGreaterThanOrEqual(1);
    }
    // `a = "😀" bad = 1` puts `b` at UTF-16 column 10, which is Unicode scalar column 9.
    const wlAstral = await f.wordLists({ document: 'a = "😀" bad = 1\n' });
    expect(wlAstral.ok).toBe(false);
    if (!wlAstral.ok) {
      expect(wlAstral.error.line).toBe(1);
      expect(wlAstral.error.column).toBe(9);
    }
    const tp = await f.textPolicy({
      mode: "set",
      document: 'a = "😀" bad = 1\n',
    });
    expect(tp.ok).toBe(false);
    if (!tp.ok) {
      expect(tp.error.line).toBe(1);
      expect(tp.error.column).toBe(9);
    }
  });
});

describe("PanGloss v0.53.0 #1688 lexiconSuppliedRoots", () => {
  it("replays recorded v0.53.0 lexicon-supplied-roots transcript", async () => {
    const e = engine();
    try {
      expect(await e.loadProject(fixture("lexicon-supplied-roots"))).toEqual({
        ok: true,
        value: undefined,
      });
      expect(await e.lexicon(suppliedDoc)).toMatchObject({ ok: true });
      expect(await e.lexiconSuppliedRoots()).toEqual({
        ok: true,
        value: {
          complete: true,
          ids: ["pgl_AAAAAAAAAAAAAAAAAAAAAA", "pgl_AAAAAAAAAAAAAAAAAAAAAQ"],
        },
      });
      expect(await e.lexiconSuppliedRoots({ class: "v", gloss: "ROOT" })).toEqual({
        ok: true,
        value: {
          complete: true,
          ids: ["pgl_AAAAAAAAAAAAAAAAAAAAAA"],
        },
      });
      expect(await e.lexiconSuppliedRoots({ class: "n" })).toEqual({
        ok: true,
        value: { complete: true, ids: [] },
      });
      expect(await e.lexiconSuppliedRoots({ gloss: "absent" })).toEqual({
        ok: true,
        value: { complete: true, ids: [] },
      });
    } finally {
      await e.dispose();
    }
  });

  it("rejects malformed lexiconSuppliedRoots replies and forwards through EnginePool and CachingEngine", async () => {
    expect(mapLexiconSuppliedRoots({ id: "1", type: "result", ids: [] }).ok).toBe(false);
    expect(mapLexiconSuppliedRoots({ id: "1", type: "result", complete: true, ids: [1] }).ok).toBe(
      false,
    );
    const f = new FakeEngine({ analyses: {}, known: [], stems: {} });
    const pool = new EnginePool({ create: () => new CachingEngine(f) });
    const handle = pool.engine("/fake");
    await handle.lexicon(suppliedDoc);
    expect(await handle.lexiconSuppliedRoots?.({ class: "V", gloss: "go" })).toEqual({
      ok: true,
      value: { complete: true, ids: ["pgl_AAAAAAAAAAAAAAAAAAAAAQ"] },
    });
    await pool.dispose();
  });
});

describe("PanGloss v0.53.0 #1749 stems groupByStem + wordCounts + candidates", () => {
  it("replays recorded v0.53.0 stems-grouped transcript with ranked candidates and empty candidates", async () => {
    const e = engine();
    try {
      expect(await e.loadProject(fixture("stems-grouped"))).toEqual({
        ok: true,
        value: undefined,
      });
      const grouped = await e.stems(["dad", "da"], {
        groupByStem: true,
        wordCounts: { dad: 5, da: 2 },
        limit: 3,
      });
      expect(grouped.ok).toBe(true);
      if (grouped.ok) {
        expect(grouped.value.candidates?.map((c) => [c.stem, c.wordCount, c.tokens])).toEqual([
          ["da", 2, 7],
          ["dad", 1, 5],
        ]);
        expect(grouped.value.candidates?.[0]?.words.map((w) => [w.word, w.count])).toEqual([
          ["dad", 5],
          ["da", 2],
        ]);
        expect(grouped.value.candidates?.[0]?.words[0]?.morphemeInfo?.mrEd?.form).toBe("-d");
      }

      const empty = await e.stems(["zzzq"], { groupByStem: true });
      expect(empty.ok).toBe(true);
      if (empty.ok) expect(empty.value.candidates).toEqual([]);

      expect(await e.stems([], { groupByStem: true })).toEqual({
        ok: true,
        value: { results: [], candidates: [], complete: true },
      });
      expect(await e.stems([])).toEqual({
        ok: true,
        value: { results: [], complete: true },
      });
    } finally {
      await e.dispose();
    }
  });

  it("rejects malformed candidates and groups in FakeEngine", async () => {
    const bad: ServeResult = {
      id: "1",
      type: "result",
      results: [],
      complete: true,
      classInfo: {},
      candidates: "nope",
    };
    expect(mapStems(bad, []).ok).toBe(false);

    const f = new FakeEngine({
      analyses: {},
      known: [],
      stems: {
        dad: [
          { stem: "dad", classes: [sigVerb], parse: { morphemes: ["dad"], rootIndex: 0 } },
          { stem: "da", classes: [sigVerb], parse: { morphemes: ["da", "mrEd"], rootIndex: 0 } },
        ],
        da: [{ stem: "da", classes: [sigVerb], parse: { morphemes: ["da"], rootIndex: 0 } }],
      },
    });
    await f.loadProject("/fake");
    const r = await f.stems(["dad", "da"], { groupByStem: true, wordCounts: { dad: 5, da: 2 } });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.candidates?.map((c) => [c.stem, c.wordCount, c.tokens])).toEqual([
        ["da", 2, 7],
        ["dad", 1, 5],
      ]);
    }
  });
});

describe("PanGloss v0.53.0 #1584 screen casePolicy and row form", () => {
  it("maps ScreenRow.form and keys CachingEngine.screen on casePolicy", async () => {
    const mapped = mapScreen(
      {
        id: "1",
        type: "result",
        queries: { q: { status: "followed", members: [] } },
        rows: [
          { index: 0, wordform: "Sokwemtu", uses: ["q"], form: "lowercase" },
          { index: 1, wordform: "sokwemtu", uses: ["q"], form: "written" },
          { index: 2, wordform: "Zzz" },
        ],
      },
      ["Sokwemtu", "sokwemtu", "Zzz"],
    );
    expect(mapped).toEqual({
      ok: true,
      value: {
        status: { state: "followed", members: [] },
        rows: [
          { index: 0, wordform: "Sokwemtu", answer: "maybe", form: "lowercase" },
          { index: 1, wordform: "sokwemtu", answer: "maybe", form: "written" },
          { index: 2, wordform: "Zzz", answer: "no" },
        ],
      },
    });

    const f = new FakeEngine({
      analyses: {
        selu: {
          word: "selu",
          detail: "full",
          status: "ok",
          capped: false,
          guessed: false,
          workSteps: 1,
          elapsedMs: 1,
          analyses: [
            {
              id: "a-selu",
              index: 0,
              surface: "selu",
              guessed: false,
              morphs: [
                {
                  form: "selu",
                  formWs: "en",
                  headword: "selu",
                  gloss: "go",
                  glossWs: "en",
                  kind: "stem",
                  guessed: false,
                  entryId: "e1",
                  formId: "f1",
                  msaId: "m1",
                },
              ],
            },
          ],
        },
      },
      known: [],
    });
    await f.loadProject("/fake");
    const c = new CachingEngine(f);
    const objs = [{ kind: "root" as const, id: "e1" }];
    const exact = await c.screen(objs, ["Selu"], { casePolicy: "exact" });
    const folded = await c.screen(objs, ["Selu"], { casePolicy: "written-then-lower" });
    expect(exact.ok && exact.value.rows).toEqual([{ index: 0, wordform: "Selu", answer: "no" }]);
    expect(folded.ok && folded.value.rows).toEqual([
      { index: 0, wordform: "Selu", answer: "maybe", form: "lowercase" },
    ]);
  });
});
