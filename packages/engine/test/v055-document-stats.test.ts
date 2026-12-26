import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CachingEngine,
  DOCUMENT_STATS_MAX_ID_BYTES,
  EnginePool,
  FakeEngine,
  mapDocumentStats,
  mapSuggest,
  type PanGlossEngine,
  ServeEngine,
  SpellEngine,
  supportsOp,
} from "../src/index.ts";

const fakePangloss = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const transcript = fileURLToPath(
  new URL("./fixtures/document-stats.transcript.jsonl", import.meta.url),
);

function serveFrom() {
  return new ServeEngine({
    command: process.execPath,
    prefixArgs: ["--experimental-strip-types", fakePangloss],
    readyTimeoutMs: 10_000,
  });
}

describe("documentStats mapping and validation", () => {
  it("maps valid documentStats replace and close replies", () => {
    const open = mapDocumentStats({
      id: "1",
      type: "result",
      documentId: "file:///a.md",
      open: true,
      openDocs: 1,
      usedBytes: 360,
      limits: { maxBytes: 8_388_608, maxDocs: 8 },
      coverage: {
        checkedTypes: 0,
        incompleteTypes: 0,
        pendingTypes: 1,
        reason: "pending",
        revision: "rev_0",
        state: "partial",
        tokens: 5,
        types: 1,
        uncountedTypes: 0,
        unparsedTypes: 0,
      },
      totals: {
        incompleteTypes: 0,
        parsedTypes: 0,
        tokens: 5,
        types: 1,
        unparsedTypes: 0,
      },
    });
    expect(open).toMatchObject({
      ok: true,
      value: {
        documentId: "file:///a.md",
        open: true,
        openDocs: 1,
        usedBytes: 360,
        limits: { maxBytes: 8_388_608, maxDocs: 8 },
        coverage: { state: "partial", reason: "pending", tokens: 5, types: 1 },
        totals: { tokens: 5, types: 1 },
      },
    });

    const closed = mapDocumentStats({
      id: "2",
      type: "result",
      documentId: "file:///a.md",
      open: false,
      openDocs: 0,
      usedBytes: 0,
      limits: { maxBytes: 8_388_608, maxDocs: 8 },
    });
    expect(closed).toEqual({
      ok: true,
      value: {
        documentId: "file:///a.md",
        open: false,
        openDocs: 0,
        usedBytes: 0,
        limits: { maxBytes: 8_388_608, maxDocs: 8 },
      },
    });
  });

  it("rejects malformed documentStats replies", () => {
    expect(mapDocumentStats({ id: "1", type: "result", open: true })).toMatchObject({
      ok: false,
      error: { code: "bad_reply" },
    });
    expect(
      mapDocumentStats({
        id: "1",
        type: "result",
        documentId: "a",
        open: true,
        openDocs: 1,
        usedBytes: 10,
        limits: { maxBytes: -1, maxDocs: 8 },
      }),
    ).toMatchObject({ ok: false, error: { code: "bad_reply" } });
  });

  it("maps documentCoverage on suggest replies and omits it when absent", () => {
    const withCov = mapSuggest({
      id: "1",
      type: "result",
      documentCoverage: "partial",
      results: [
        {
          status: "suggestions",
          complete: true,
          suggestions: [{ word: "taga", kind: "edit", edits: 1 }],
        },
      ],
    });
    expect(withCov).toMatchObject({
      ok: true,
      value: { documentCoverage: "partial", suggestions: [{ word: "taga" }] },
    });

    const withoutCov = mapSuggest({
      id: "2",
      type: "result",
      results: [{ status: "none", complete: true, suggestions: [] }],
    });
    expect(withoutCov.ok && withoutCov.value.documentCoverage).toBeUndefined();
  });
});

describe("ServeEngine documentStats + suggest.documentId", () => {
  it("replays document-stats.transcript.jsonl through ServeClient KNOWN_FIELDS", async () => {
    const engine = serveFrom();
    try {
      expect(await engine.loadProject(transcript)).toEqual({ ok: true, value: undefined });
      expect(supportsOp(engine, "documentStats")).toBe(true);

      const docId = "file:///tmp/vern-doc-stats-sample.md";
      const opened = await engine.documentStats({
        documentId: docId,
        replace: "taga taga taga taga taga",
        maxChecks: 0,
      });
      expect(opened).toMatchObject({
        ok: true,
        value: {
          documentId: docId,
          open: true,
          openDocs: 1,
          usedBytes: 360,
          limits: { maxBytes: 8_388_608, maxDocs: 8 },
          coverage: { state: "partial", reason: "pending", pendingTypes: 1, tokens: 5 },
          totals: { tokens: 5, types: 1, parsedTypes: 0 },
        },
      });

      const withDoc = await engine.suggest("tga", { documentId: docId, maxSuggestions: 5 });
      expect(withDoc).toMatchObject({
        ok: true,
        value: {
          documentCoverage: "partial",
          suggestions: [{ word: "taga" }, { word: "ga" }, { word: "ba" }, { word: "da" }],
        },
      });

      const closed = await engine.documentStats({ documentId: docId, close: true });
      expect(closed).toMatchObject({
        ok: true,
        value: { documentId: docId, open: false, openDocs: 0, usedBytes: 0 },
      });

      const withoutDoc = await engine.suggest("tga", { maxSuggestions: 5 });
      expect(withoutDoc.ok).toBe(true);
      if (withoutDoc.ok) {
        expect(withoutDoc.value.documentCoverage).toBeUndefined();
        expect(withoutDoc.value.suggestions[0]?.word).toBe("ga");
      }
    } finally {
      await engine.dispose();
    }
  });

  it("validates documentId length, exclusivity, and maxChecks before sending", async () => {
    const engine = serveFrom();
    try {
      expect(await engine.loadProject(transcript)).toEqual({ ok: true, value: undefined });
      expect(await engine.documentStats({ documentId: "", replace: "a" })).toMatchObject({
        ok: false,
        error: { code: "bad_request" },
      });
      expect(
        await engine.documentStats({
          documentId: "x".repeat(DOCUMENT_STATS_MAX_ID_BYTES + 1),
          replace: "a",
        }),
      ).toMatchObject({ ok: false, error: { code: "bad_request" } });
      expect(
        await engine.documentStats({ documentId: "a", close: true, replace: "x" }),
      ).toMatchObject({ ok: false, error: { code: "bad_request" } });
      expect(
        await engine.documentStats({ documentId: "a", close: true, maxChecks: 0 }),
      ).toMatchObject({ ok: false, error: { code: "bad_request" } });
      expect(
        await engine.documentStats({ documentId: "a", edits: [], replace: "x" }),
      ).toMatchObject({ ok: false, error: { code: "bad_request" } });
      expect(
        await engine.documentStats({
          documentId: "a",
          replace: "x",
          language: "en",
          grammarId: "g1",
        }),
      ).toMatchObject({ ok: false, error: { code: "bad_request" } });
      expect(
        await engine.documentStats({ documentId: "a", replace: "x", maxChecks: 4097 }),
      ).toMatchObject({ ok: false, error: { code: "bad_request" } });
    } finally {
      await engine.dispose();
    }
  });

  it("returns unsupported_op when server ready omits documentStats", async () => {
    const basic = fileURLToPath(new URL("./fixtures/basic.transcript.jsonl", import.meta.url));
    const engine = serveFrom();
    try {
      expect(await engine.loadProject(basic)).toEqual({ ok: true, value: undefined });
      expect(supportsOp(engine, "documentStats")).toBe(false);
      expect(
        await engine.documentStats({ documentId: "doc-1", replace: "abc", maxChecks: 0 }),
      ).toMatchObject({ ok: false, error: { code: "unsupported_op" } });
    } finally {
      await engine.dispose();
    }
  });

  it("verifies transcript fixture parses cleanly with pin v0.55.0", () => {
    const text = readFileSync(transcript, "utf8");
    const first = JSON.parse(text.split("\n")[0] as string) as { pin: string };
    expect(first.pin).toBe("v0.55.0");
  });
});

describe("CachingEngine, EnginePool, FakeEngine, and SpellEngine", () => {
  it("CachingEngine passes documentStats through without invalidating analyze cache", async () => {
    let analyzeCalls = 0;
    const inner = new FakeEngine({
      analyses: {
        taga: {
          word: "taga",
          detail: "full",
          status: "ok",
          analyses: [],
          capped: false,
          guessed: false,
          workSteps: 1,
          elapsedMs: 1,
        },
      },
      known: ["taga"],
      suggestions: { tga: ["taga", "ga"] },
    });
    const origAnalyze = inner.analyze.bind(inner);
    inner.analyze = async (w, o) => {
      analyzeCalls++;
      return origAnalyze(w, o);
    };
    await inner.loadProject("p");
    // Give inner a cacheable grammar identity so CachingEngine caches analyze.
    const cacheableState = { ...inner.state, grammar: { grammarId: "g1", cacheable: true } };
    Object.defineProperty(inner, "state", {
      get: () => cacheableState as PanGlossEngine["state"],
      configurable: true,
    });
    const cached = new CachingEngine(inner);

    await cached.analyze("taga");
    expect(analyzeCalls).toBe(1);
    const ds = await cached.documentStats({
      documentId: "file:///a.md",
      replace: "taga taga",
      maxChecks: 0,
    });
    expect(ds.ok).toBe(true);
    await cached.analyze("taga");
    expect(analyzeCalls).toBe(1);
  });

  it("FakeEngine tracks open docs, limits, close, and suggest documentCoverage", async () => {
    const fake = new FakeEngine({
      analyses: {},
      known: ["ga"],
      suggestions: { tga: ["taga", "ga"] },
      documentStatsLimits: { maxBytes: 100, maxDocs: 2 },
    });
    await fake.loadProject("p");
    expect(supportsOp(fake, "documentStats")).toBe(true);

    const a = await fake.documentStats({
      documentId: "d1",
      replace: "taga taga",
      maxChecks: 0,
    });
    expect(a).toMatchObject({ ok: true, value: { open: true, openDocs: 1, usedBytes: 9 } });

    const b = await fake.documentStats({ documentId: "d2", replace: "ga", maxChecks: 0 });
    expect(b).toMatchObject({ ok: true, value: { open: true, openDocs: 2, usedBytes: 11 } });

    expect(
      await fake.documentStats({ documentId: "d3", replace: "ba", maxChecks: 0 }),
    ).toMatchObject({ ok: false, error: { code: "bad_request", reason: "documents_full" } });

    expect(
      await fake.documentStats({ documentId: "d1", replace: "x".repeat(120), maxChecks: 0 }),
    ).toMatchObject({ ok: false, error: { code: "request_too_large" } });

    const s1 = await fake.suggest("tga", { documentId: "d1" });
    expect(s1).toMatchObject({ ok: true, value: { documentCoverage: "complete" } });
    const s2 = await fake.suggest("tga", { documentId: "missing" });
    expect(s2).toMatchObject({
      ok: false,
      error: { code: "bad_request", reason: "document_unknown" },
    });

    expect(fake.suggestDocumentIds).toEqual(["d1", "missing"]);
    expect(await fake.documentStats({ documentId: "d1", close: true })).toMatchObject({
      ok: true,
      value: { open: false, openDocs: 1, usedBytes: 2 },
    });
    expect(
      await fake.documentStats({ documentId: "d3", replace: "ba", maxChecks: 0 }),
    ).toMatchObject({ ok: true, value: { open: true, openDocs: 2 } });
    expect(await fake.documentStats({ documentId: "x".repeat(257), replace: "a" })).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
  });

  it("SpellEngine.suggestions forwards documentId to engine.suggest", async () => {
    const fake = new FakeEngine({
      analyses: {},
      known: [],
      suggestions: { tga: ["taga", "ga"] },
    });
    await fake.loadProject("p");
    await fake.documentStats({ documentId: "doc-1", replace: "taga taga", maxChecks: 0 });
    const spell = new SpellEngine(fake);

    const res = await spell.suggestions("tga", undefined, ["en"], undefined, "doc-1");
    expect(res).toMatchObject({
      kind: "ok",
      outcome: { documentCoverage: "complete" },
    });
    expect(fake.suggestDocumentIds).toEqual(["doc-1"]);

    await spell.suggestions("tga");
    expect(fake.suggestDocumentIds).toEqual(["doc-1", undefined]);
  });

  it("SpellEngine.suggestions retries once without documentId on document_unknown", async () => {
    const fake = new FakeEngine({
      analyses: {},
      known: [],
      suggestions: { tga: ["taga", "ga"] },
    });
    await fake.loadProject("p");
    const evicted: string[] = [];
    const spell = new SpellEngine(fake, {
      onDocumentUnknown: (id) => evicted.push(id),
    });

    const res = await spell.suggestions("tga", undefined, ["en"], undefined, "closed-doc");
    expect(res).toMatchObject({
      kind: "ok",
      outcome: { status: "suggestions", suggestions: [{ word: "taga" }, { word: "ga" }] },
    });
    expect(evicted).toEqual(["closed-doc"]);
    expect(fake.suggestDocumentIds).toEqual(["closed-doc", undefined]);
  });

  it("ServeEngine close: true on idle/disposed engine does not spawn", async () => {
    const engine = serveFrom();
    const r = await engine.documentStats({ documentId: "doc-1", close: true });
    expect(r).toMatchObject({ ok: true, value: { open: false, openDocs: 0, usedBytes: 0 } });
    expect(engine.state.kind).toBe("idle");
  });

  it("EnginePool close: true does not spawn or restart an unloaded or non-ready engine", async () => {
    let created = 0;
    const pool = new EnginePool({
      create: () => {
        created++;
        return new FakeEngine({ analyses: {}, known: [] });
      },
    });
    const engine = pool.engine("p");
    const r = await engine.documentStats({ documentId: "doc-1", close: true });
    expect(r).toMatchObject({ ok: true, value: { open: false, openDocs: 0, usedBytes: 0 } });
    expect(created).toBe(0);
    await pool.dispose();

    // Even with a resident engine in non-ready state (error), close: true skips use().
    let loads = 0;
    const failingPool = new EnginePool({
      create: () => {
        const inner = new FakeEngine({ analyses: {}, known: [] });
        const origLoad = inner.loadProject.bind(inner);
        inner.loadProject = async (p) => {
          loads++;
          return loads === 1
            ? { ok: false as const, error: { code: "exited", message: "boom" } }
            : origLoad(p);
        };
        return inner;
      },
    });
    const failingEngine = failingPool.engine("p2");
    await failingEngine.loadProject("p2");
    const beforeLoads = loads;
    const closeRes = await failingEngine.documentStats({ documentId: "doc-2", close: true });
    expect(closeRes).toMatchObject({ ok: true, value: { open: false, openDocs: 0, usedBytes: 0 } });
    expect(loads).toBe(beforeLoads);
    await failingPool.dispose();
  });
});
