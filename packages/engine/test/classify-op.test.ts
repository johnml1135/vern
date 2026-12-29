import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  CachingEngine,
  CLASSIFY_BUCKETS,
  classOfBucket,
  EnginePool,
  FakeEngine,
  inBackground,
  mapClassify,
  ServeEngine,
  SpellEngine,
} from "../src/index.ts";
import type { ServeResult } from "../src/serve-client.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const recorded = fileURLToPath(new URL("./fixtures/classify.transcript.jsonl", import.meta.url));
const stamp = (c: string) => c.repeat(64);

const engines: ServeEngine[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.dispose()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function engine(): ServeEngine {
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs: [fake],
    readyTimeoutMs: 10_000,
    requestTimeoutMs: 5_000,
  });
  engines.push(e);
  return e;
}

/** A transcript written for the test, hand-made from serve-protocol.md (the recorded one is `classify.transcript.jsonl`). */
function transcript(capabilities: string[], entries: unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), "vern-classify-"));
  dirs.push(dir);
  const path = join(dir, "t.jsonl");
  const lines = [
    { type: "transcript", pin: "test", schema: "pangloss.serve", schemaVersion: 4 },
    {
      type: "ready",
      schema: "pangloss.serve",
      schemaVersion: 4,
      loadMs: 1,
      diagnostics: [],
      capabilities,
      inputsStamp: stamp("0"),
    },
    ...entries,
  ];
  writeFileSync(path, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return path;
}

const reply = (over: Record<string, unknown>): ServeResult =>
  ({
    id: "1",
    type: "result",
    complete: true,
    inputsStamp: stamp("a"),
    results: [],
    ...over,
  }) as ServeResult;

describe("mapClassify", () => {
  it("reads the recorded v0.57.0 buckets, rule ids, evidence and summary", () => {
    const lines = readFileSync(recorded, "utf8").trim().split("\n");
    const second = JSON.parse(lines[4] as string).response;
    const r = mapClassify({ id: "1", ...second }, 4);
    expect(r.ok && r.value.results.map((c) => [c.bucket, c.ruleId])).toEqual([
      ["unknown", undefined],
      ["non-word", "policy.no-letter"],
      ["non-word", "policy.urls"],
      ["out-of-inventory", "script.out-of-inventory"],
    ]);
    expect(r.ok && r.value.complete).toBe(true);
    expect(r.ok && r.value.inputsStamp).toMatch(/^[0-9a-f]{64}$/);
    expect(r.ok && r.value.summary?.buckets[0]).toEqual({
      bucket: "non-word",
      ruleId: "policy.no-letter",
      types: 1,
      tokens: 1,
    });
    expect(r.ok && r.value.results[3]?.evidence).toHaveProperty("outOfInventoryLetters");
  });

  it("keeps a processed prefix with complete false and the stop reason", () => {
    const r = mapClassify(
      reply({ complete: false, stopReason: "timed_out", results: [{ bucket: "accepted" }] }),
      3,
    );
    expect(r).toMatchObject({
      ok: true,
      value: { complete: false, stopReason: "timed_out", results: [{ bucket: "accepted" }] },
    });
  });

  it("keeps normalized only when it came, and fails whole on a bad reply", () => {
    const n = mapClassify(
      reply({
        results: [{ bucket: "accepted", normalized: { text: "a", appliedEquivalences: ["x"] } }],
      }),
      1,
    );
    expect(n.ok && n.value.results[0]?.normalized).toEqual({
      text: "a",
      appliedEquivalences: ["x"],
    });
    for (const bad of [
      reply({ results: [{ bucket: 5 }] }),
      reply({ results: [{ bucket: "accepted" }, { bucket: "accepted" }] }),
      reply({ results: undefined }),
      reply({ complete: false, results: [{ bucket: "accepted" }, { bucket: "accepted" }] }),
    ])
      expect(mapClassify(bad, 1)).toMatchObject({ ok: false, error: { code: "bad_reply" } });
  });

  it("shows a bucket a newer PanGloss added as unknown with its name, not as an error", () => {
    const r = mapClassify(reply({ results: [{ bucket: "brand-new" }, { bucket: "accepted" }] }), 2);
    expect(r).toMatchObject({
      ok: true,
      value: {
        results: [{ bucket: "unknown", futureBucket: "brand-new" }, { bucket: "accepted" }],
      },
    });
  });

  it("groups all twelve buckets into the Words view's five", () => {
    expect(CLASSIFY_BUCKETS.map((b) => [b, classOfBucket(b)])).toEqual([
      ["accepted", "accepted"],
      ["ignored", "ignored"],
      ["non-word", "undecided"],
      ["encoding-defect", "undecided"],
      ["other-script", "other-language"],
      ["wrong-script", "undecided"],
      ["mixed-script", "undecided"],
      ["out-of-inventory", "unknown"],
      ["other-language", "other-language"],
      ["likely-typo", "unknown"],
      ["incomplete", "undecided"],
      ["unknown", "unknown"],
    ]);
  });
});

describe("ServeEngine classify", () => {
  it("replays the recorded v0.57.0 exchange: buckets, a policy that makes non-words, languages, a refusal", async () => {
    const e = engine();
    expect(await e.loadProject(recorded)).toEqual({ ok: true, value: undefined });
    const words = [
      "da",
      "Da",
      "dad",
      "zzz",
      "d\u0430d",
      "\u043f\u0440\u0438\u0432\u0435\u0442",
      "123",
      "https://example.org/x",
    ];
    const first = await e.classify(words, { includeSummary: true });
    expect(first.ok && first.value.results.map((c) => c.bucket)).toEqual([
      "unknown",
      "unknown",
      "unknown",
      "out-of-inventory",
      "incomplete",
      "other-script",
      // No letter: the shipped default policy says so before the grammar is asked (PanGloss#1528).
      "non-word",
      "out-of-inventory",
    ]);
    expect(first.ok && first.value.summary?.totalTypes).toBe(8);
    expect(first.ok && first.value.inputsStamp).toMatch(/^[0-9a-f]{64}$/);

    await e.textPolicy({
      mode: "set",
      document:
        'format = "pangloss-text-policy/v1"\n\n[non_word_rules]\nurls = true\nno_letter = true\n',
    });
    const withPolicy = await e.classify(["da", "123", "https://example.org/x", "zzz"], {
      includeSummary: true,
    });
    expect(withPolicy.ok && withPolicy.value.results.map((c) => [c.bucket, c.ruleId])).toEqual([
      ["unknown", undefined],
      ["non-word", "policy.no-letter"],
      ["non-word", "policy.urls"],
      ["out-of-inventory", "script.out-of-inventory"],
    ]);

    const near = await e.classify(["da", "zzz"], {
      languages: ["xx"],
      casePolicy: "exact",
      similarity: { enabled: true, maxResults: 3 },
    });
    expect(near.ok && near.value.results[0]).toMatchObject({
      bucket: "likely-typo",
      source: "similarity",
      evidence: { nearMisses: [{ word: "ga", distance: 1 }] },
    });

    // The empty word is refused before it is sent; the wire refusal is in the recording.
    expect(await e.classify([""])).toMatchObject({ ok: false, error: { code: "bad_request" } });
    const dup = await e.classify(["da", "da", "zzz"]);
    expect(dup.ok && dup.value.results).toHaveLength(3);
  });

  it("answers unsupported_op when ready does not list classify, and an empty list needs no request", async () => {
    const e = engine();
    await e.loadProject(transcript(["check"], []));
    expect(await e.classify(["a"])).toMatchObject({ ok: false, error: { code: "unsupported_op" } });
    expect(await e.classify([])).toEqual({ ok: true, value: { results: [], complete: true } });
  });

  it("returns the processed prefix when PanGloss stops, and cancelled when the call is aborted", async () => {
    const e = engine();
    await e.loadProject(
      transcript(
        ["check", "classify"],
        [
          {
            request: { op: "classify", words: ["a", "b", "c"] },
            response: {
              type: "result",
              op: "classify",
              inputsStamp: stamp("1"),
              complete: false,
              stopReason: "timed_out",
              results: [{ bucket: "accepted" }],
            },
          },
        ],
      ),
    );
    const r = await e.classify(["a", "b", "c"]);
    expect(r).toMatchObject({
      ok: true,
      value: { complete: false, stopReason: "timed_out", results: [{ bucket: "accepted" }] },
    });
    const ac = new AbortController();
    ac.abort();
    expect(await e.classify(["a"], { signal: ac.signal })).toMatchObject({
      ok: false,
      error: { code: "cancelled" },
    });
  });
});

describe("classify through the engine layers", () => {
  it("a pooled engine and a CachingEngine reach the inner engine, nothing is remembered", async () => {
    const inner = new FakeEngine({ analyses: {}, known: ["ga"] });
    const pool = new EnginePool({ create: () => inner });
    const handle = pool.engine("/p");
    await handle.loadProject("/p");
    expect(await handle.classify?.(["ga", "zz"])).toMatchObject({
      ok: true,
      value: { results: [{ bucket: "accepted" }, { bucket: "unknown" }] },
    });
    const caching = new CachingEngine(inner);
    await caching.classify(["ga"]);
    await caching.classify(["ga"]);
    expect(inner.classifyCalls).toHaveLength(3);
    await handle.dispose();
  });

  it("a pooled engine and a CachingEngine forward queryWords", async () => {
    const inner = new FakeEngine({ analyses: {}, known: ["ga"] });
    const asked: unknown[] = [];
    const answer = { ok: true as const, value: { rows: [], members: [], cancelled: false } };
    inner.queryWords = async (...a) => {
      asked.push(a);
      return answer;
    };
    const pool = new EnginePool({ create: () => inner });
    const handle = pool.engine("/p");
    await handle.loadProject("/p");
    const query = { version: "motif.query.v2", from: "wordforms", where: { morph: "go" } } as const;
    const opts = { lane: "background" } as const;
    expect(await handle.queryWords(query, ["ga"], opts)).toBe(answer);
    expect(await new CachingEngine(inner).queryWords(query, ["ga"], opts)).toBe(answer);
    expect(asked).toEqual([
      [query, ["ga"], opts],
      [query, ["ga"], opts],
    ]);
    await handle.dispose();
  });

  it("says unsupported_op over an engine without classify, and the background lane carries it", async () => {
    const bare = { ...new FakeEngine({ analyses: {}, known: [] }), classify: undefined } as never;
    expect(await new CachingEngine(bare).classify(["a"])).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
    const fakeE = new FakeEngine({ analyses: {}, known: ["ga"] });
    await fakeE.loadProject("/p");
    const r = await inBackground(fakeE).classify?.(["ga"]);
    expect(r).toMatchObject({ ok: true, value: { results: [{ bucket: "accepted" }] } });
  });

  it("FakeEngine answers by the verdict, lets a test script the rest, and honours noClassify and an abort", async () => {
    const e = new FakeEngine({
      analyses: {},
      known: ["ga"],
      classified: { livre: { bucket: "other-language", source: "dictionary", language: "fr" } },
    });
    expect(await e.classify(["ga"])).toMatchObject({ ok: false, error: { code: "not_loaded" } });
    await e.loadProject("/p");
    const r = await e.classify(["ga", "livre", "zz"], { languages: ["fr"] });
    expect(r.ok && r.value.results.map((c) => c.bucket)).toEqual([
      "accepted",
      "other-language",
      "unknown",
    ]);
    expect(e.classifyCalls[1]?.languages).toEqual(["fr"]);
    const none = new FakeEngine({ analyses: {}, known: [], noClassify: true });
    await none.loadProject("/p");
    expect(await none.classify(["a"])).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
  });
});

describe("SpellEngine classify", () => {
  const loaded = async (data: ConstructorParameters<typeof FakeEngine>[0]) => {
    const e = new FakeEngine(data);
    await e.loadProject("/p");
    return e;
  };

  it("asks the distinct words once, with the languages and case policy, and keeps one stamp", async () => {
    const e = await loaded({ analyses: {}, known: ["ga"] });
    const s = new SpellEngine(e, { batchSize: 2 });
    const r = await s.classify(["ga", "zz", "ga", "qq"], undefined, ["fr"]);
    expect(r.ok && [...r.value.results].map(([w, c]) => [w, c.bucket])).toEqual([
      ["ga", "accepted"],
      ["zz", "unknown"],
      ["qq", "unknown"],
    ]);
    expect(r.ok && r.value.inputsStamp).toMatch(/^[0-9a-f]{64}$/);
    expect(e.classifyCalls.map((c) => c.words)).toEqual([["ga", "zz"], ["qq"]]);
    expect(e.classifyCalls.every((c) => c.languages?.[0] === "fr")).toBe(true);
  });

  it("resumes after a prefix, fails timed_out on none, and maps cancel", async () => {
    const e = await loaded({ analyses: {}, known: [] });
    const calls: string[][] = [];
    e.classify = async (words) => {
      calls.push([...words]);
      return {
        ok: true,
        value: { results: [{ bucket: "unknown" }], complete: false, stopReason: "timed_out" },
      };
    };
    const s = new SpellEngine(e, { batchSize: 3 });
    const r = await s.classify(["a", "b", "c"]);
    expect(calls).toEqual([["a", "b", "c"], ["b", "c"], ["c"]]);
    expect(r.ok && r.value.results.size).toBe(3);
    e.classify = async () => ({
      ok: true,
      value: { results: [], complete: false, stopReason: "timed_out" },
    });
    expect(await s.classify(["a"])).toMatchObject({ ok: false, error: { code: "timed_out" } });
    e.classify = async () => ({
      ok: true,
      value: { results: [], complete: false, stopReason: "cancelled" },
    });
    expect(await s.classify(["a"])).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });

  it("asks again once when the batches disagree on the stamp, then reports stale_inputs, never one answer from two", async () => {
    const e = await loaded({ analyses: {}, known: [] });
    let n = 0;
    e.classify = async (words) => ({
      ok: true,
      value: {
        results: words.map(() => ({ bucket: "unknown" as const })),
        complete: true,
        inputsStamp: stamp(String(n++ % 2)),
      },
    });
    const s = new SpellEngine(e, { batchSize: 1 });
    expect(await s.classify(["a", "b"])).toMatchObject({
      ok: false,
      error: { code: "stale_inputs" },
    });
    expect(n).toBe(4);
    // A move that settles on the second ask is one consistent answer.
    let calls = 0;
    e.classify = async (words) => ({
      ok: true,
      value: {
        results: words.map(() => ({ bucket: "unknown" as const })),
        complete: true,
        inputsStamp: stamp(calls++ === 1 ? "1" : "0"),
      },
    });
    const ok = await s.classify(["a", "b"]);
    expect(ok.ok && ok.value.inputsStamp).toBe(stamp("0"));
  });
});
