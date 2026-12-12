import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseTranscript } from "../src/fake-pangloss.ts";
import {
  CachingEngine,
  FakeEngine,
  type PanGlossEngine,
  type ScreenResult,
  ServeEngine,
} from "../src/index.ts";
import { joinScreens, mapScreen, SCREEN_BATCH_WORDS, screenBatches } from "../src/screen.ts";
import type { ServeResult } from "../src/serve-client.ts";

const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const witnessPath = fileURLToPath(new URL("./fixtures/witness.transcript.jsonl", import.meta.url));
const witness = parseTranscript(readFileSync(witnessPath, "utf8"));
const ROOT_GA = "949b5f1e-7bdb-4516-8559-fd35f7360972";
const roots = [{ kind: "root", id: ROOT_GA }];

/** The recorded reply to the screen request with these words. */
const recorded = (words: string[], extra?: (r: Record<string, unknown>) => boolean) => {
  const e = witness.entries.find(
    (x) =>
      x.request.op === "screen" &&
      JSON.stringify(x.request.words) === JSON.stringify(words) &&
      (extra?.(x.request) ?? true),
  );
  if (!e) throw new Error("no such recorded screen");
  return { id: "1", ...e.response } as unknown as ServeResult;
};

const engines: ServeEngine[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.dispose()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
async function serve(path: string, prefixArgs: string[] = [fake]): Promise<ServeEngine> {
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs,
    readyTimeoutMs: 10_000,
    requestTimeoutMs: 5_000,
  });
  engines.push(e);
  expect(await e.loadProject(path)).toEqual({ ok: true, value: undefined });
  return e;
}

describe("ServeEngine.screen over the recorded transcript", () => {
  it("maps the maybe/no answers and the followed query", async () => {
    const e = await serve(witnessPath);
    expect(await e.screen(roots, ["ga", "taga", "tada", "da"])).toEqual({
      ok: true,
      value: {
        rows: [
          { index: 0, wordform: "ga", answer: "maybe" },
          { index: 1, wordform: "taga", answer: "maybe" },
          { index: 2, wordform: "tada", answer: "no" },
          { index: 3, wordform: "da", answer: "no" },
        ],
        status: {
          state: "followed",
          members: [{ kind: "root", id: ROOT_GA, status: "followed", matched: 1 }],
        },
      } satisfies ScreenResult,
    });
  });

  it("reports a refused query with its code and an undecided reason per row", async () => {
    const e = await serve(witnessPath);
    const r = await e.screen(
      [{ kind: "root", id: "00000000-0000-0000-0000-000000000001" }],
      ["ga", "taga"],
    );
    expect(r.ok && r.value.status).toMatchObject({
      state: "refused",
      code: "mark.unknown-id",
      members: [{ status: "refused", code: "mark.unknown-id", matched: 0 }],
    });
    expect(r.ok && r.value.rows[0]).toEqual({
      index: 0,
      wordform: "ga",
      answer: "undecided",
      reason: "mark.unknown-id",
    });
  });

  it("refuses bad input without asking serve, and answers no words at once", async () => {
    const e = await serve(witnessPath);
    for (const w of ["", "a b", "a\tb"]) {
      expect(await e.screen(roots, [w])).toMatchObject({
        ok: false,
        error: { code: "bad_request" },
      });
    }
    expect(await e.screen([], ["a"])).toMatchObject({ ok: false, error: { code: "bad_request" } });
    expect(await e.screen(roots, [])).toEqual({
      ok: true,
      value: { rows: [], status: { state: "followed", members: [] } },
    });
    const ac = new AbortController();
    ac.abort();
    expect(await e.screen(roots, ["ga"], { signal: ac.signal })).toMatchObject({
      ok: false,
      error: { code: "cancelled" },
    });
  });

  it("answers unsupported_op when ready does not list screen", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-screen-"));
    dirs.push(dir);
    const path = join(dir, "t.jsonl");
    const lines = readFileSync(witnessPath, "utf8").split("\n");
    const ready = JSON.parse(lines[1] as string) as { capabilities: string[] };
    ready.capabilities = ready.capabilities.filter((c) => c !== "screen");
    lines[1] = JSON.stringify(ready);
    writeFileSync(path, lines.join("\n"));
    const e = await serve(path);
    expect(await e.screen(roots, ["ga"])).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
  });
});

describe("mapScreen", () => {
  it("makes a request a bound stopped an error with its reason, never partial rows", () => {
    // Recorded: maxWork 1 stops after one row with stopReason work_limit.
    const reply = recorded(["ga", "taga", "da"], (r) => r.maxWork === 1);
    expect(reply.stopReason).toBe("work_limit");
    expect(mapScreen(reply, ["ga", "taga", "da"])).toMatchObject({
      ok: false,
      error: { code: "work_limit" },
    });
    expect(mapScreen({ ...reply, stopReason: "cancelled" }, ["ga"])).toMatchObject({
      ok: false,
      error: { code: "cancelled", message: "screen cancelled" },
    });
  });

  describe("a stopped cascade build (build.status stopped)", () => {
    const stopped = (stopReason: string): ServeResult =>
      ({
        id: "1",
        type: "result",
        stopReason,
        build: { status: "stopped", reason: stopReason },
        counts: { yes: 0, no: 0, undecided: 0 },
        rows: [],
      }) as unknown as ServeResult;

    it("maps a deadline to build_deadline", () => {
      expect(mapScreen(stopped("deadline"), ["ga", "da"])).toMatchObject({
        ok: false,
        error: { code: "build_deadline" },
      });
    });

    it("keeps a cancel as cancelled", () => {
      expect(mapScreen(stopped("cancelled"), ["ga"])).toMatchObject({
        ok: false,
        error: { code: "cancelled", message: "screen cancelled" },
      });
    });

    it("leaves a deadline with a built build as deadline", () => {
      const reply = { ...stopped("deadline"), build: { status: "built" } } as ServeResult;
      expect(mapScreen(reply, ["ga"])).toMatchObject({ ok: false, error: { code: "deadline" } });
    });

    it("maps an unknown future build status with normal rows as before", () => {
      const reply = recorded(["ga", "taga", "tada", "da"]);
      const future = { ...reply, build: { ...(reply.build as object), status: "warming" } };
      expect(mapScreen(future as ServeResult, ["ga", "taga", "tada", "da"])).toEqual(
        mapScreen(reply, ["ga", "taga", "tada", "da"]),
      );
    });
  });

  it("carries the build's own words when the cascade is refused", () => {
    // Output of v0.39.24 on the MIT witness fw-metathesis-switch-indices (a metathesis rule the FST does not model).
    const reply = {
      id: "1",
      type: "result",
      build: {
        detail: "not modelled: phonology rules: metathesis rule 0a16445c",
        reason: "construct.phonology-rules",
        status: "refused",
      },
      queries: {
        q: {
          code: "construct.phonology-rules",
          members: [{ id: "59812fa2", kind: "root", matched: 1, status: "followed" }],
          status: "refused",
        },
      },
      rows: [
        {
          index: 0,
          wordform: "tika",
        },
      ],
    } as unknown as ServeResult;
    expect(mapScreen(reply, ["tika"])).toEqual({
      ok: true,
      value: {
        rows: [
          { index: 0, wordform: "tika", answer: "undecided", reason: "construct.phonology-rules" },
        ],
        status: {
          state: "refused",
          code: "construct.phonology-rules",
          detail: "not modelled: phonology rules: metathesis rule 0a16445c",
          members: [{ kind: "root", id: "59812fa2", status: "followed", matched: 1 }],
        },
      },
    });
  });

  it("reads a refused build with no per-query status as a refused query, its rows undecided", () => {
    const reply = {
      id: "1",
      type: "result",
      build: { status: "refused", reason: "construct.phonology-rules", detail: "not modelled" },
      queries: {},
      rows: [{ index: 0, wordform: "tika" }],
    } as unknown as ServeResult;
    expect(mapScreen(reply, ["tika"])).toEqual({
      ok: true,
      value: {
        rows: [
          { index: 0, wordform: "tika", answer: "undecided", reason: "construct.phonology-rules" },
        ],
        status: {
          state: "refused",
          code: "construct.phonology-rules",
          detail: "not modelled",
          members: [],
        },
      },
    });
  });

  it("reads rows version 2: uses is maybe, queryReasons is undecided, neither is no", () => {
    const reply = {
      id: "1",
      type: "result",
      build: { status: "built" },
      queries: { q: { status: "followed", members: [] } },
      rows: [
        { index: 0, wordform: "a", affected: "maybe", uses: ["q"] },
        {
          index: 1,
          wordform: "b",
          affected: "undecided",
          queryReasons: { q: "budget.query-build" },
        },
        { index: 2, wordform: "c", affected: "no" },
      ],
    } as unknown as ServeResult;
    expect(mapScreen(reply, ["a", "b", "c"])).toMatchObject({
      ok: true,
      value: {
        rows: [
          { index: 0, wordform: "a", answer: "maybe" },
          { index: 1, wordform: "b", answer: "undecided", reason: "budget.query-build" },
          { index: 2, wordform: "c", answer: "no" },
        ],
      },
    });
  });

  it("rejects a rows version 1 row, so an older PanGloss fails loudly instead of answering no", () => {
    const reply = {
      id: "1",
      type: "result",
      build: { status: "built" },
      queries: { q: { status: "followed", members: [] } },
      rows: [{ index: 0, wordform: "ga", queries: { q: "maybe" }, uses: ["q"] }],
    } as unknown as ServeResult;
    expect(mapScreen(reply, ["ga"])).toMatchObject({
      ok: false,
      error: { code: "bad_reply", message: expect.stringContaining("older than v0.39.25") },
    });
  });

  it.each([
    ["a short row list", (r: ServeResult) => ({ ...r, rows: [] })],
    ["a missing status", (r: ServeResult) => ({ ...r, queries: {} })],
    [
      "a uses that is not a list of names",
      (r: ServeResult) => ({
        ...r,
        rows: (r.rows as Record<string, unknown>[]).map((x) => ({ ...x, uses: "q" })),
      }),
    ],
    [
      "a shifted wordform",
      (r: ServeResult) => ({
        ...r,
        rows: (r.rows as Record<string, unknown>[]).map((x) => ({ ...x, wordform: "zz" })),
      }),
    ],
  ])("rejects %s as bad_reply", (_n, damage) => {
    const good = recorded(
      ["ga", "taga", "tada", "da"],
      (r) => r.queries !== undefined && !r.maxWork,
    );
    const reply = damage(good);
    expect(mapScreen(reply, ["ga", "taga", "tada", "da"])).toMatchObject({
      ok: false,
      error: { code: "bad_reply" },
    });
  });
});

describe("batches", () => {
  it("splits by word count and by bytes, and joins rows in order", () => {
    const many = Array.from({ length: SCREEN_BATCH_WORDS * 2 + 1 }, (_, i) => `w${i}`);
    expect(screenBatches(many).map((b) => b.length)).toEqual([
      SCREEN_BATCH_WORDS,
      SCREEN_BATCH_WORDS,
      1,
    ]);
    const long = ["a".repeat(500_000), "b".repeat(500_000), "c"];
    expect(screenBatches(long).map((b) => b.length)).toEqual([1, 2]);
    const part = (w: string): ScreenResult => ({
      rows: [{ index: 0, wordform: w, answer: "maybe" }],
      status: { state: "followed", members: [] },
    });
    expect(joinScreens([part("a"), part("b")]).rows.map((r) => r.index)).toEqual([0, 1]);
  });

  it("sends a long list in several requests and returns one answer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-screen-"));
    dirs.push(dir);
    const log = join(dir, "log");
    const script = `const fs=require("fs");
console.log(JSON.stringify({type:"ready",schema:"pangloss.serve",schemaVersion:4,loadMs:1,diagnostics:[],capabilities:["screen"]}));
require("readline").createInterface({input:process.stdin}).on("line",l=>{
  const r=JSON.parse(l);fs.appendFileSync(${JSON.stringify(log)},r.words.length+"\\n");
  console.log(JSON.stringify({id:r.id,type:"result",op:"screen",build:{status:"built"},
    queries:{q:{status:"followed",members:[]}},
    rows:r.words.map((w,i)=>({index:i,wordform:w,uses:["q"]}))}))})`;
    const e = await serve("ignored", ["-e", script, "--"]);
    const words = Array.from({ length: SCREEN_BATCH_WORDS + 5 }, (_, i) => `w${i}`);
    const r = await e.screen(roots, words);
    expect(r.ok && r.value.rows.map((x) => x.index)).toEqual(words.map((_, i) => i));
    expect(readFileSync(log, "utf8")).toBe(`${SCREEN_BATCH_WORDS}\n5\n`);
  });
});

describe("FakeEngine and CachingEngine screen", () => {
  const data = {
    analyses: {},
    known: ["kept"],
  };
  it("FakeEngine says no to the unknown and undecided to a known word it has no analysis of", async () => {
    const f = new FakeEngine(data);
    await f.loadProject("p");
    const r = await f.screen(roots, ["kept", "zz"]);
    expect(r.ok && r.value.rows.map((x) => x.answer)).toEqual(["undecided", "no"]);
  });

  /** An engine that counts screens and reports the grammar identity it is given. */
  function counting(grammarId: string) {
    let calls = 0;
    const inner = new FakeEngine(data);
    const state = { current: grammarId };
    const engine: PanGlossEngine = {
      get state() {
        const s = inner.state;
        return s.kind === "ready"
          ? {
              ...s,
              grammar: { grammarId: state.current, cacheable: !state.current.endsWith("+unknown") },
            }
          : s;
      },
      onStateChange: (l) => inner.onStateChange(l),
      loadProject: (p) => inner.loadProject(p),
      analyze: (w, o) => inner.analyze(w, o),
      readings: (w, o) => inner.readings(w, o),
      segment: (r, o) => inner.segment(r, o),
      check: (w, o) => inner.check(w, o),
      suggest: (w, o) => inner.suggest(w, o),
      stems: (w, o) => inner.stems(w, o),
      stemPreview: (w, s, c, o) => inner.stemPreview(w, s, c, o),
      inventory: (o) => inner.inventory(o),
      lexicon: (d, o) => inner.lexicon(d, o),
      screen: (o, w, opts) => {
        calls++;
        return inner.screen(o, w, opts);
      },
      dispose: () => inner.dispose(),
    };
    return { engine, calls: () => calls, state };
  }

  it("reuses a screen under a cacheable grammar and forgets it when the grammar changes", async () => {
    const c = counting("pg1:a:b:1+abc");
    const cache = new CachingEngine(c.engine);
    await cache.loadProject("p");
    await cache.screen(roots, ["kept"]);
    await cache.screen(roots, ["kept"]);
    expect(c.calls()).toBe(1);
    await cache.screen(roots, ["zz"]);
    expect(c.calls()).toBe(2);
    c.state.current = "pg1:c:d:1+abc";
    await cache.screen(roots, ["kept"]);
    expect(c.calls()).toBe(3);
  });

  it("never keeps a refused screen, and hands out copies of a kept one", async () => {
    const refused: ScreenResult = {
      rows: [{ index: 0, wordform: "kept", answer: "undecided", reason: "x" }],
      status: { state: "refused", code: "x", members: [] },
    };
    let calls = 0;
    let reply: ScreenResult = refused;
    const c = counting("pg1:a:b:1+abc");
    const engine: PanGlossEngine = {
      ...c.engine,
      get state() {
        return c.engine.state;
      },
      onStateChange: (l) => c.engine.onStateChange(l),
      loadProject: (p) => c.engine.loadProject(p),
      analyze: (w, o) => c.engine.analyze(w, o),
      readings: (w, o) => c.engine.readings(w, o),
      segment: (r, o) => c.engine.segment(r, o),
      check: (w, o) => c.engine.check(w, o),
      suggest: (w, o) => c.engine.suggest(w, o),
      stems: (w, o) => c.engine.stems(w, o),
      stemPreview: (w, s, k, o) => c.engine.stemPreview(w, s, k, o),
      inventory: (o) => c.engine.inventory(o),
      lexicon: (d, o) => c.engine.lexicon(d, o),
      screen: async () => {
        calls++;
        return { ok: true, value: structuredClone(reply) };
      },
      dispose: () => c.engine.dispose(),
    };
    const cache = new CachingEngine(engine);
    await cache.loadProject("p");
    await cache.screen(roots, ["kept"]);
    await cache.screen(roots, ["kept"]);
    expect(calls).toBe(2);
    reply = {
      rows: [{ index: 0, wordform: "kept", answer: "maybe" }],
      status: { state: "followed", members: [] },
    };
    const first = await cache.screen(roots, ["kept"]);
    if (first.ok) first.value.rows[0] = { index: 0, wordform: "kept", answer: "no" };
    const again = await cache.screen(roots, ["kept"]);
    expect(calls).toBe(3);
    expect(again.ok && again.value.rows[0]?.answer).toBe("maybe");
  });

  it("never reuses a screen when the build is not cacheable", async () => {
    const c = counting("pg1:a:b:1+unknown");
    const cache = new CachingEngine(c.engine);
    await cache.loadProject("p");
    await cache.screen(roots, ["kept"]);
    await cache.screen(roots, ["kept"]);
    expect(c.calls()).toBe(2);
  });
});
