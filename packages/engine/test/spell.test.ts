import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  type CheckVerdict,
  FakeEngine,
  type PanGlossEngine,
  type Result,
  ServeEngine,
  SpellCache,
  SpellEngine,
  type SuggestOutcome,
} from "../src/index.ts";

// A fake `pangloss serve` that replays hand-written `check` and `suggest` JSON, shaped as
// PanGloss serve-protocol.md ("Op `check`") and the suggest contract v1 describe them.
const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const dirs: string[] = [];
const engines: ServeEngine[] = [];
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.dispose()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ready = (capabilities: string[]) => ({
  type: "ready",
  schema: "pangloss.serve",
  schemaVersion: 4,
  loadMs: 1,
  diagnostics: [],
  grammarId: "pg1:aa:bb:0.39.99+0123456789ab",
  configHash: "cc",
  capabilities,
});

async function serveFile(path: string): Promise<ServeEngine> {
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs: [fake],
    readyTimeoutMs: 10_000,
    requestTimeoutMs: 5_000,
  });
  engines.push(e);
  expect(await e.loadProject(path)).toEqual({ ok: true, value: undefined });
  return e;
}

async function serve(capabilities: string[], entries: object[]): Promise<ServeEngine> {
  const dir = mkdtempSync(join(tmpdir(), "vern-spell-"));
  dirs.push(dir);
  const path = join(dir, "t.jsonl");
  const lines = [
    { type: "transcript", pin: "test", schema: "pangloss.serve", schemaVersion: 4 },
    ready(capabilities),
    ...entries,
  ];
  writeFileSync(path, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const e = new ServeEngine({
    command: process.execPath,
    prefixArgs: [fake],
    readyTimeoutMs: 10_000,
    requestTimeoutMs: 5_000,
  });
  engines.push(e);
  expect(await e.loadProject(path)).toEqual({ ok: true, value: undefined });
  return e;
}

const suggestEntry = {
  request: { op: "suggest", word: "kitbu", maxSuggestions: 8 },
  response: {
    type: "result",
    op: "suggest",
    word: "kitbu",
    results: [
      {
        language: "swh",
        status: "suggestions",
        suggestions: [
          { word: "kitabu", kind: "edit", edits: 1 },
          { word: "kitabu", kind: "edit", edits: 1 },
          { word: "kibu", kind: "edit", edits: 1 },
        ],
        complete: true,
        candidatesTried: 40,
        verified: 3,
      },
    ],
  },
};

describe("ServeEngine check and suggest", () => {
  it("maps the verdicts PanGloss v0.39.24 recorded, in order", async () => {
    // Recorded from the real binary on the MIT conformance witness (see scripts/record-transcript.mjs).
    const e = await serveFile(
      fileURLToPath(new URL("./fixtures/witness.transcript.jsonl", import.meta.url)),
    );
    expect(await e.check(["ga", "Ga", "tada", "zzz", "taga"])).toEqual({
      ok: true,
      value: [
        { status: "accepted", language: "en", form: "written" },
        { status: "accepted", language: "en", form: "lowercase" },
        { status: "misspelled", language: "en" },
        { status: "incomplete", language: "en", limits: ["invalid_shape"] },
        { status: "accepted", language: "en", form: "written" },
      ],
    });
    expect(await e.check(["Ga"], { casePolicy: "exact" })).toMatchObject({
      ok: true,
      value: [{ status: "incomplete", limits: ["invalid_shape"] }],
    });
    expect(await e.check(["ga"], { languages: ["zz"] })).toMatchObject({
      ok: true,
      value: [{ status: "unknown-language" }],
    });
  });

  it("maps suggest, dropping repeats", async () => {
    const e = await serve(["parse", "check", "suggest"], [suggestEntry]);
    const r = await e.suggest("kitbu", { maxSuggestions: 8 });
    expect(r).toEqual({
      ok: true,
      value: {
        status: "suggestions",
        suggestions: [
          { word: "kitabu", kind: "edit", edits: 1 },
          { word: "kibu", kind: "edit", edits: 1 },
        ],
        complete: true,
      },
    });
  });

  it("refuses suggest when ready does not list it, sending nothing", async () => {
    const e = await serve(["parse", "check"], []);
    const r = await e.suggest("kitbu");
    expect(r).toMatchObject({ ok: false, error: { code: "unsupported_op" } });
  });

  it("refuses check when ready lacks it: no parse substitute", async () => {
    const e = await serve(["parse"], []);
    expect(await e.check(["kitabu"])).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
    const spell = await new SpellEngine(e).verdicts(["kitabu"]);
    expect(spell).toMatchObject({ ok: false, error: { code: "unsupported_op" } });
  });

  it("sends casePolicy and languages with check", async () => {
    const e = await serve(
      ["check"],
      [
        {
          request: {
            op: "check",
            checks: [{ word: "a" }],
            languages: ["swh"],
            casePolicy: "exact",
          },
          response: {
            type: "result",
            op: "check",
            results: [{ status: "accepted" }],
            wordforms: 1,
          },
        },
      ],
    );
    expect(await e.check(["a"], { languages: ["swh"], casePolicy: "exact" })).toEqual({
      ok: true,
      value: [{ status: "accepted" }],
    });
  });
});

describe("SpellEngine", () => {
  it("dedupes, batches and caches finished verdicts only", async () => {
    const calls: string[][] = [];
    const stub = {
      state: {
        kind: "ready",
        project: "/p",
        loadMs: 0,
        grammar: { grammarId: "g1", cacheable: true },
      },
      check: async (words: string[]): Promise<Result<CheckVerdict[]>> => {
        calls.push(words);
        return {
          ok: true,
          value: words.map(
            (w): CheckVerdict =>
              w === "a"
                ? { status: "accepted" }
                : w === "c"
                  ? { status: "incomplete", limits: ["capped"] }
                  : { status: "misspelled" },
          ),
        };
      },
    } as unknown as PanGlossEngine;
    const spell = new SpellEngine(stub, { batchSize: 2 });
    const r = await spell.verdicts(["a", "b", "a", "c"]);
    expect(r.ok && [...r.value.entries()].map(([w, v]) => [w, v.status])).toEqual([
      ["a", "accepted"],
      ["b", "misspelled"],
      ["c", "incomplete"],
    ]);
    expect(calls).toEqual([["a", "b"], ["c"]]);
    await spell.verdicts(["a", "b", "c"]);
    expect(calls).toEqual([["a", "b"], ["c"], ["c"]]);
  });

  it("stops between batches on abort", async () => {
    const inner = new FakeEngine({ analyses: {}, known: [] });
    await inner.loadProject("/p");
    const ac = new AbortController();
    ac.abort();
    const r = await new SpellEngine(inner).verdicts(["a"], ac.signal);
    expect(r).toMatchObject({ ok: false, error: { code: "cancelled" } });
  });

  it("reports unavailable suggestions on a server without suggest, then serves them when present", async () => {
    const without = await serve(["parse", "check"], []);
    expect(await new SpellEngine(without).suggestions("kitbu")).toEqual({ kind: "unavailable" });

    const withIt = await serve(["parse", "check", "suggest"], [suggestEntry]);
    const spell = new SpellEngine(withIt, { cache: new SpellCache() });
    const got = await spell.suggestions("kitbu");
    expect(got.kind === "ok" && got.outcome.suggestions.map((s) => s.word)).toEqual([
      "kitabu",
      "kibu",
    ]);
    // Second ask is served from the cache: the transcript holds the request once.
    const again = await spell.suggestions("kitbu");
    expect(again).toEqual(got);
  });

  it("passes a suggest error through", async () => {
    const stub = {
      state: { kind: "ready", project: "/p", loadMs: 0, capabilities: ["suggest"] },
      suggest: async (): Promise<Result<SuggestOutcome>> => ({
        ok: false,
        error: { code: "internal", message: "boom" },
      }),
    } as unknown as PanGlossEngine;
    expect(await new SpellEngine(stub).suggestions("x")).toMatchObject({
      kind: "error",
      error: { code: "internal" },
    });
  });
});

// An engine as the pool hands it out: idle until the first request loads it (pool.ts), then ready with the
// capabilities of its server. Spell must start the load, never read `state` first.
function lazyEngine(capabilities: string[]) {
  let state: unknown = { kind: "idle" };
  const calls: string[] = [];
  const ready = {
    kind: "ready",
    project: "/p",
    loadMs: 0,
    capabilities,
    grammar: { grammarId: "g", cacheable: true },
  };
  const engine = {
    get state() {
      return state;
    },
    check: async (words: string[]): Promise<Result<CheckVerdict[]>> => {
      calls.push("check");
      state = ready;
      if (!capabilities.includes("check"))
        return { ok: false, error: { code: "unsupported_op", message: "no check" } };
      return { ok: true, value: words.map(() => ({ status: "misspelled" as const })) };
    },
    suggest: async (): Promise<Result<SuggestOutcome>> => {
      calls.push("suggest");
      state = ready;
      if (!capabilities.includes("suggest"))
        return { ok: false, error: { code: "unsupported_op", message: "no suggest" } };
      return {
        ok: true,
        value: {
          status: "suggestions",
          complete: true,
          suggestions: [{ word: "b", kind: "edit", edits: 1 }],
        },
      };
    },
  } as unknown as PanGlossEngine;
  return { engine, calls };
}

describe("SpellEngine on an engine that is not loaded yet", () => {
  it("asks a capable idle engine, which loads it", async () => {
    const { engine, calls } = lazyEngine(["check", "suggest"]);
    const spell = new SpellEngine(engine);
    expect(await spell.verdicts(["a"])).toMatchObject({ ok: true });
    expect(calls).toEqual(["check"]);
    const got = await new SpellEngine(lazyEngine(["check", "suggest"]).engine).suggestions("a");
    expect(got.kind).toBe("ok");
  });

  it("calls an incapable idle engine unavailable only after it answered", async () => {
    const { engine } = lazyEngine(["parse"]);
    const spell = new SpellEngine(engine);
    expect(await spell.verdicts(["a"])).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
    expect(await spell.suggestions("a")).toEqual({ kind: "unavailable" });
  });
});

describe("SpellEngine cache key and batches", () => {
  const counting = () => {
    const sent: { words: string[]; casePolicy?: string }[] = [];
    const engine = {
      state: {
        kind: "ready",
        project: "/p",
        loadMs: 0,
        grammar: { grammarId: "g", configHash: "c", cacheable: true },
      },
      check: async (words: string[], opts: { casePolicy?: string }) => {
        sent.push({ words, ...(opts.casePolicy ? { casePolicy: opts.casePolicy } : {}) });
        return { ok: true as const, value: words.map(() => ({ status: "misspelled" as const })) };
      },
    } as unknown as PanGlossEngine;
    return { engine, sent };
  };

  it("does not share verdicts between case policies or language sets", async () => {
    const { engine, sent } = counting();
    const cache = new SpellCache();
    await new SpellEngine(engine, { cache }).verdicts(["a"]);
    await new SpellEngine(engine, { cache, casePolicy: "exact" }).verdicts(["a"]);
    await new SpellEngine(engine, { cache }).verdicts(["a"], undefined, ["swh"]);
    await new SpellEngine(engine, { cache }).verdicts(["a"], undefined, ["swh"]);
    expect(sent.map((s) => s.casePolicy)).toEqual([
      "written-then-lower",
      "exact",
      "written-then-lower",
    ]);
  });

  it("clamps the batch size to serve's 65,536 checks and at least 1", async () => {
    const { engine, sent } = counting();
    const words = Array.from({ length: 65_537 }, (_, i) => `w${i}`);
    await new SpellEngine(engine, { batchSize: 1_000_000 }).verdicts(words);
    expect(sent.map((s) => s.words.length)).toEqual([65_536, 1]);
    const { engine: e2, sent: s2 } = counting();
    await new SpellEngine(e2, { batchSize: 0 }).verdicts(["a", "b"]);
    expect(s2.map((s) => s.words.length)).toEqual([1, 1]);
  });
});
