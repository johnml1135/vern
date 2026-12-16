import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ServeEngine, SpellEngine, type SuggestLookup, type SuggestOutcome } from "../src/index.ts";

// Staged suggest (#447, PanGloss #1326): `ready.suggestStaging` recommends `firstAnswerMs` and `timeoutMs`; a request
// that sends `firstAnswerMs` gets zero or more `partial` frames and then its one final `result`. Replayed from
// hand-written transcripts; live/tam-staged.test.ts runs the real pinned PanGloss (v0.43.2) on the tam sample, where a word with
// no near neighbour is the one that stays busy past `firstAnswerMs`.
const fake = fileURLToPath(new URL("../src/fake-pangloss.ts", import.meta.url));
const dirs: string[] = [];
const engines: ServeEngine[] = [];
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.dispose()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ready = (staging: object | undefined) => ({
  type: "ready",
  schema: "pangloss.serve",
  schemaVersion: 4,
  loadMs: 1,
  diagnostics: [],
  grammarId: "pg1:aa:bb:0.42.0+0123456789ab",
  configHash: "cc",
  capabilities: ["parse", "check", "suggest", "screen"],
  ...(staging ? { suggestStaging: staging } : {}),
});

const group = (suggestions: string[], complete: boolean, extra: object = {}) => ({
  language: "tam",
  status: suggestions.length ? "suggestions" : "none",
  suggestions: suggestions.map((word) => ({ word, kind: "edit", edits: 1 })),
  complete,
  ...extra,
});
const partial = {
  op: "suggest",
  word: "kitbu",
  stage: 1,
  screen: "used",
  results: [group(["kitabu"], false, { stopReason: "stage" })],
};
const final = {
  type: "result",
  op: "suggest",
  word: "kitbu",
  stage: 2,
  screen: "used",
  results: [group(["kitabu", "kitambo"], true)],
};

async function serve(staging: object | undefined, entries: object[]): Promise<ServeEngine> {
  const dir = mkdtempSync(join(tmpdir(), "vern-staged-"));
  dirs.push(dir);
  const path = join(dir, "t.jsonl");
  const lines = [
    { type: "transcript", pin: "test", schema: "pangloss.serve", schemaVersion: 4 },
    ready(staging),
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

const recommended = { firstAnswerMs: 1000, timeoutMs: 3000 };

describe("staged suggest on the wire (#447)", () => {
  it("reads the recommended times from ready", async () => {
    const e = await serve(recommended, []);
    expect(e.state).toMatchObject({ kind: "ready", suggestStaging: recommended });
    const none = await serve(undefined, []);
    expect(none.state).not.toHaveProperty("suggestStaging");
    const bad = await serve({ firstAnswerMs: 3000, timeoutMs: 3000 }, []);
    expect(bad.state).not.toHaveProperty("suggestStaging");
  });

  it("sends firstAnswerMs, hands each partial to onPartial before the final result, and returns the final", async () => {
    const e = await serve(recommended, [
      {
        request: { op: "suggest", word: "kitbu", firstAnswerMs: 1000, timeoutMs: 3000 },
        partials: [partial],
        response: final,
      },
    ]);
    const seen: SuggestOutcome[] = [];
    const r = await e.suggest("kitbu", {
      firstAnswerMs: 1000,
      timeoutMs: 3000,
      onPartial: (p) => seen.push(p),
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      complete: false,
      stopReason: "stage",
      suggestions: [{ word: "kitabu" }],
    });
    expect(r).toMatchObject({
      ok: true,
      value: { complete: true, suggestions: [{ word: "kitabu" }, { word: "kitambo" }] },
    });
  });

  it("sends no firstAnswerMs and calls no onPartial to a PanGloss that advertises no staging", async () => {
    const e = await serve(undefined, [
      { request: { op: "suggest", word: "kitbu", timeoutMs: 1000 }, response: final },
    ]);
    const seen: SuggestOutcome[] = [];
    const r = await e.suggest("kitbu", {
      firstAnswerMs: 1000,
      timeoutMs: 1000,
      onPartial: (p) => seen.push(p),
    });
    expect(r).toMatchObject({ ok: true, value: { complete: true } });
    expect(seen).toEqual([]);
  });

  it("a request that finishes before the first answer gets one frame and no partial", async () => {
    const e = await serve(recommended, [
      {
        request: { op: "suggest", word: "kitbu", firstAnswerMs: 1000, timeoutMs: 3000 },
        response: final,
      },
    ]);
    const seen: SuggestOutcome[] = [];
    const r = await e.suggest("kitbu", {
      firstAnswerMs: 1000,
      timeoutMs: 3000,
      onPartial: (p) => seen.push(p),
    });
    expect(r).toMatchObject({ ok: true, value: { complete: true } });
    expect(seen).toEqual([]);
  });
});

describe("SpellEngine over a staged PanGloss (#447)", () => {
  const entry = {
    request: {
      op: "suggest",
      word: "kitbu",
      firstAnswerMs: 1000,
      timeoutMs: 3000,
      maxSuggestions: 10,
    },
    partials: [partial],
    response: final,
  };

  it("takes both times from ready, not from its own timeout, shows the partial marked, and caches only the final", async () => {
    const e = await serve(recommended, [entry]);
    const spell = new SpellEngine(e, { timeoutMs: 250 });
    const first: SuggestLookup[] = [];
    const last = await spell.suggestions("kitbu", undefined, undefined, (l) => first.push(l));
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      kind: "ok",
      stillLooking: true,
      outcome: { complete: false, suggestions: [{ word: "kitabu" }] },
    });
    expect(last).toMatchObject({ kind: "ok", outcome: { complete: true } });
    expect(last).not.toHaveProperty("stillLooking");
    // The transcript has no second entry: a repeat that reached serve would be an error.
    const again = await spell.suggestions("kitbu", undefined, undefined, (l) => first.push(l));
    expect(again).toMatchObject({ kind: "ok", outcome: { complete: true } });
    expect(first).toHaveLength(1);
  });

  it("keeps nothing of a partial when the ask is cancelled", async () => {
    const e = await serve(recommended, [{ ...entry, response: { type: "hold" } }]);
    const spell = new SpellEngine(e);
    const abort = new AbortController();
    const first: SuggestLookup[] = [];
    const p = spell.suggestions("kitbu", abort.signal, undefined, (l) => {
      first.push(l);
      abort.abort();
    });
    expect(await p).toMatchObject({ kind: "stopped" });
    expect(first).toHaveLength(1);
  });

  it("hands on no partial that arrives after the ask was cancelled", async () => {
    const abort = new AbortController();
    const stub = {
      state: { kind: "ready", project: "/p", loadMs: 0, suggestStaging: recommended },
      suggest: async (_w: string, o: { onPartial?: (p: SuggestOutcome) => void }) => {
        abort.abort();
        o.onPartial?.({ status: "suggestions", suggestions: [], complete: false });
        return { ok: false as const, error: { code: "cancelled", message: "cancelled" } };
      },
    };
    const first: SuggestLookup[] = [];
    const r = await new SpellEngine(stub as never).suggestions(
      "kitbu",
      abort.signal,
      undefined,
      (l) => first.push(l),
    );
    expect(r).toMatchObject({ kind: "stopped" });
    expect(first).toEqual([]);
  });

  it("sends no first-answer request and no timeout where PanGloss advertises no staging", async () => {
    const e = await serve(undefined, [
      { request: { op: "suggest", word: "kitbu", maxSuggestions: 10 }, response: final },
    ]);
    const spell = new SpellEngine(e);
    const first: SuggestLookup[] = [];
    expect(
      await spell.suggestions("kitbu", undefined, undefined, (l) => first.push(l)),
    ).toMatchObject({ kind: "ok", outcome: { complete: true } });
    expect(first).toEqual([]);
  });
});
