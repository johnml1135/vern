import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  type CheckVerdict,
  FakeEngine,
  mapCheckReply,
  type PanGlossEngine,
  type Result,
  ServeEngine,
  SpellEngine,
  type SuggestOutcome,
} from "../src/index.ts";
import type { ServeResult } from "../src/serve-client.ts";

// A fake `pangloss serve` that replays transcripts. `check` verdicts come from witness.transcript.jsonl, recorded
// from the pinned PanGloss (scripts/record-transcript.mjs), and so are the `suggest` answers (edits, diacritic,
// unknown language, stops, edit caps). The rest stays hand-written: the pinned
// v0.39.25 never says `wrong-script` (#1051; probed, it answers
// `incomplete`/`invalid_shape`), and capability, batching and cache cases need replies a real binary will not give.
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

// Hand-written because a real binary never repeats a word in one answer, and `serve` has no way to make it: the
// "drops repeats" test needs a reply with a duplicate (two language groups that find the same word).
const suggestEntry = {
  request: { op: "suggest", word: "kitbu", maxSuggestions: 10, timeoutMs: 1000 },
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
  it("maps the verdicts PanGloss v0.39.25 recorded, in order", async () => {
    // Recorded from the real binary on the MIT conformance witness (see scripts/record-transcript.mjs).
    const e = await serveFile(
      fileURLToPath(new URL("./fixtures/witness.transcript.jsonl", import.meta.url)),
    );
    expect(await e.check(["ga", "Ga", "tada", "zzz", "taga"])).toEqual({
      ok: true,
      value: [
        { status: "accepted", language: "en", source: "grammar", form: "written" },
        { status: "accepted", language: "en", source: "grammar", form: "lowercase" },
        { status: "misspelled", language: "en", source: "grammar" },
        { status: "incomplete", language: "en", source: "grammar", limits: ["invalid_shape"] },
        { status: "accepted", language: "en", source: "grammar", form: "written" },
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

  it("maps the suggest PanGloss v0.39.25 recorded: edits, the screen and the edit cap", async () => {
    const e = await serveFile(
      fileURLToPath(new URL("./fixtures/witness.transcript.jsonl", import.meta.url)),
    );
    expect(await e.suggest("gaa", { maxSuggestions: 10, timeoutMs: 1000 })).toEqual({
      ok: true,
      value: {
        status: "suggestions",
        suggestions: [
          { word: "ga", kind: "edit", edits: 1 },
          { word: "taga", kind: "edit", edits: 2 },
          { word: "ba", kind: "edit", edits: 2 },
          { word: "da", kind: "edit", edits: 2 },
        ],
        complete: true,
        screen: "used",
        maxEditsApplied: 2,
      },
    });
    expect(await e.suggest("ga", { maxSuggestions: 10, timeoutMs: 1000 })).toMatchObject({
      ok: true,
      value: { status: "accepted", suggestions: [] },
    });
  });

  it("maps suggest: diacritic, unknown language, a stop and the edit caps, as recorded", async () => {
    const e = await serveFile(
      fileURLToPath(new URL("./fixtures/witness.transcript.jsonl", import.meta.url)),
    );
    const o = { maxSuggestions: 10, timeoutMs: 1000 };
    expect(await e.suggest("gá", o)).toMatchObject({
      ok: true,
      value: { status: "suggestions", suggestions: [{ word: "ga", kind: "diacritic", edits: 0 }] },
    });
    expect(await e.suggest("gaa", { ...o, languages: ["zz"] })).toMatchObject({
      ok: true,
      value: { status: "unknown-language", suggestions: [], complete: true },
    });
    expect(await e.suggest("gaa", { ...o, maxSuggestions: 1 })).toEqual({
      ok: true,
      value: {
        status: "suggestions",
        suggestions: [{ word: "ga", kind: "edit", edits: 1 }],
        complete: false,
        stopReason: "max_suggestions",
        screen: "used",
        maxEditsApplied: 2,
      },
    });
    expect(await e.suggest("gaa", { ...o, maxEdits: 0 })).toMatchObject({
      ok: true,
      value: { status: "none", suggestions: [], maxEditsApplied: 0 },
    });
    expect(await e.suggest("gaa", { ...o, maxEdits: 1 })).toMatchObject({
      ok: true,
      value: { suggestions: [{ word: "ga", kind: "edit", edits: 1 }], maxEditsApplied: 1 },
    });
  });

  it("maps suggest, dropping repeats", async () => {
    const e = await serve(["parse", "check", "suggest", "screen"], [suggestEntry]);
    const r = await e.suggest("kitbu", { maxSuggestions: 10, timeoutMs: 1000 });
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
    // Recorded: the fake only answers a request that matches the recorded one exactly, so a reply proves both were sent.
    const e = await serveFile(
      fileURLToPath(new URL("./fixtures/witness.transcript.jsonl", import.meta.url)),
    );
    expect(await e.check(["ga"], { languages: ["en"], casePolicy: "written-then-lower" })).toEqual({
      ok: true,
      value: [{ status: "accepted", language: "en", source: "grammar", form: "written" }],
    });
  });
});

describe("wrong-script (feature-detected, PanGloss #1051)", () => {
  const fix = {
    word: "kitabu",
    changes: [{ at: 3, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
  };

  it("maps a wrong-script verdict with its fix, and a source", async () => {
    const e = await serve(
      ["check"],
      [
        {
          request: { op: "check", checks: [{ word: "kit\u0430bu" }, { word: "zz" }] },
          response: {
            type: "result",
            op: "check",
            results: [
              { status: "wrong-script", language: "swh", fix },
              { status: "misspelled", source: "dictionary" },
            ],
            wordforms: 2,
          },
        },
      ],
    );
    expect(await e.check(["kit\u0430bu", "zz"])).toEqual({
      ok: true,
      value: [
        { status: "wrong-script", language: "swh", fix },
        { status: "misspelled", source: "dictionary" },
      ],
    });
  });

  it("maps foreignLetters on a rejected word, and none when the field is absent", async () => {
    const e = await serve(
      ["check"],
      [
        {
          request: { op: "check", checks: [{ word: "\u0b9a\u0bc6x" }, { word: "zz" }] },
          response: {
            type: "result",
            op: "check",
            results: [
              {
                status: "incomplete",
                limits: ["invalid_shape"],
                foreignLetters: [{ at: 2, letter: "x", script: "Latn" }],
              },
              { status: "misspelled" },
            ],
            wordforms: 2,
          },
        },
      ],
    );
    expect(await e.check(["\u0b9a\u0bc6x", "zz"])).toEqual({
      ok: true,
      value: [
        {
          status: "incomplete",
          limits: ["invalid_shape"],
          foreignLetters: [{ at: 2, letter: "x", script: "Latn" }],
        },
        { status: "misspelled" },
      ],
    });
  });

  it("degrades a wrong-script verdict whose changes lack the scripts", async () => {
    const e = await serve(
      ["check"],
      [
        {
          request: { op: "check", checks: [{ word: "x" }] },
          response: {
            type: "result",
            op: "check",
            results: [
              {
                status: "wrong-script",
                fix: { word: "kitabu", changes: [{ at: 3, from: "\u0430", to: "a" }] },
              },
            ],
            wordforms: 1,
          },
        },
      ],
    );
    expect(await e.check(["x"])).toEqual({
      ok: true,
      value: [{ status: "misspelled", degraded: "malformed-wrong-script-fix" }],
    });
  });

  it("degrades a wrong-script verdict with no usable fix to misspelled, for that word only", async () => {
    const e = await serve(
      ["check"],
      [
        {
          request: { op: "check", checks: [{ word: "x" }, { word: "y" }] },
          response: {
            type: "result",
            op: "check",
            results: [{ status: "wrong-script" }, { status: "accepted" }],
            wordforms: 2,
          },
        },
      ],
    );
    expect(await e.check(["x", "y"])).toEqual({
      ok: true,
      value: [
        { status: "misspelled", degraded: "malformed-wrong-script-fix" },
        { status: "accepted" },
      ],
    });
  });

  it("is inert on a PanGloss that never says it: no wrong-script verdict appears", async () => {
    const e = new FakeEngine({ analyses: {}, known: ["kitabu"] });
    await e.loadProject("/p");
    const r = await new SpellEngine(e).verdicts(["kit\u0430bu"]);
    expect(r.ok && r.value.get("kit\u0430bu")?.status).toBe("misspelled");
  });

  it("passes the fake engine's wrong-script verdict through and caches it", async () => {
    const e = new FakeEngine({ analyses: {}, known: [], wrongScript: { "kit\u0430bu": fix } });
    await e.loadProject("/p");
    const r = await new SpellEngine(e).verdicts(["kit\u0430bu"]);
    expect(r.ok && r.value.get("kit\u0430bu")).toEqual({ status: "wrong-script", fix });
  });
});

describe("suggest settings and slow mode", () => {
  const loaded = async (data: Partial<ConstructorParameters<typeof FakeEngine>[0]> = {}) => {
    const e = new FakeEngine({
      analyses: {},
      known: [],
      suggestions: { kitbu: ["kitabu"] },
      ...data,
    });
    await e.loadProject("/p");
    return e;
  };

  it("sends maxSuggestions, 10 by default, and no timeout or edit cap of its own", async () => {
    const e = await loaded();
    await new SpellEngine(e).suggestions("kitbu");
    expect(e.suggestCalls[0]).toMatchObject({ maxSuggestions: 10 });
    expect(e.suggestCalls[0]).not.toHaveProperty("maxEdits");
    expect(e.suggestCalls[0]).not.toHaveProperty("timeoutMs");
    await new SpellEngine(e, { maxSuggestions: 3 }).suggestions("kitbu");
    expect(e.suggestCalls[1]).toMatchObject({ maxSuggestions: 3 });
  });

  it("shows slow when suggest says the screen was not used or capped edits at 1, and stays silent when it says nothing", async () => {
    const stub = (extra: object) =>
      ({
        state: { kind: "ready", project: "/p", loadMs: 0, capabilities: ["suggest", "screen"] },
        suggest: async () => ({
          ok: true,
          value: { status: "none", suggestions: [], complete: true, ...extra },
        }),
      }) as unknown as PanGlossEngine;
    const slow = async (extra: object) =>
      (await new SpellEngine(stub(extra)).suggestions("x")) as { slow: boolean };
    expect((await slow({})).slow).toBe(false);
    expect((await slow({ screen: "used", maxEditsApplied: 2 })).slow).toBe(false);
    expect((await slow({ screen: "refused" })).slow).toBe(true);
    // `building` is the only status that means try again (PanGloss v0.43.2): preparing, not slow.
    expect(await slow({ screen: "building" })).toMatchObject({ slow: false, preparing: true });
    // The other reasons are permanent, so they are slow mode, never preparing.
    for (const screen of ["absent", "rootsSupplied", "failed"])
      expect(await slow({ screen })).toMatchObject({ slow: true });
    expect((await slow({ screen: "absent" })) as object).not.toHaveProperty("preparing");
    expect((await slow({ maxEditsApplied: 1 })).slow).toBe(true);
  });

  describe("screen status: building, or permanent", () => {
    const stub = (screen: string, caps = ["suggest", "screen"]) => {
      const e = {
        asks: 0,
        state: {
          kind: "ready",
          project: "/p",
          loadMs: 0,
          capabilities: caps,
          grammar: { grammarId: "g", configHash: "c", cacheable: true },
        },
        suggest: async () => {
          e.asks++;
          return {
            ok: true,
            value: {
              status: "suggestions",
              suggestions: [{ word: "kitabu", kind: "edit", edits: 1 }],
              complete: true,
              screen,
            },
          };
        },
      };
      return e;
    };
    const ask = async (s: SpellEngine, w: string) =>
      (await s.suggestions(w)) as { slow: boolean; preparing?: true };

    it("is slow mode, never preparing, when the build has no screen capability", async () => {
      const e = stub("absent", ["suggest"]);
      const s = new SpellEngine(e as unknown as PanGlossEngine);
      expect(await ask(s, "kitbu")).toMatchObject({ slow: true });
      expect((await ask(s, "kitbu")).preparing).toBeUndefined();
      expect(e.asks).toBe(2);
    });

    it("is preparing on every ask while PanGloss says building, and never kept", async () => {
      const e = stub("building");
      const s = new SpellEngine(e as unknown as PanGlossEngine);
      for (let i = 0; i < 6; i++)
        expect(await ask(s, "kitbu")).toMatchObject({ slow: false, preparing: true });
      expect(e.asks).toBe(6);
    });
  });

  it("reads screen and maxEditsApplied from the suggest reply", async () => {
    // Hand-written: the witness always builds the screen (`used`), so `refused` and `rootsSupplied` cannot be
    // recorded from it; the wire puts both fields on the reply, not on a group (serve-protocol.md).
    const e = await serve(
      ["suggest", "screen"],
      [
        {
          request: { op: "suggest", word: "q", maxSuggestions: 10, timeoutMs: 1000 },
          response: {
            type: "result",
            op: "suggest",
            word: "q",
            screen: "refused",
            maxEditsApplied: 1,
            results: [{ language: "swh", status: "none", complete: true, suggestions: [] }],
          },
        },
      ],
    );
    const r = await e.suggest("q", { maxSuggestions: 10, timeoutMs: 1000 });
    expect(r).toMatchObject({ ok: true, value: { screen: "refused", maxEditsApplied: 1 } });
  });

  it("keeps the check status `ignored` as `ignored`, not `accepted`", async () => {
    const e = await serve(
      ["check"],
      [
        {
          request: { op: "check", checks: [{ word: "q" }] },
          response: {
            type: "result",
            op: "check",
            results: [{ status: "ignored", source: "wordlist" }],
          },
        },
      ],
    );
    const r = await e.check(["q"]);
    expect(r).toMatchObject({ ok: true, value: [{ status: "ignored" }] });
  });

  it("reads the v0.44.0 check status `other-script` with its foreignLetters", () => {
    const reply: ServeResult = {
      id: "1",
      type: "result",
      op: "check",
      results: [
        {
          status: "other-script",
          foreignLetters: [{ at: 0, letter: "λ", script: "Grek" }],
        },
        { status: "ignored" },
      ],
    };
    expect(mapCheckReply(reply, 2)).toEqual({
      ok: true,
      value: {
        verdicts: [
          { status: "other-script", foreignLetters: [{ at: 0, letter: "λ", script: "Grek" }] },
          { status: "ignored" },
        ],
      },
    });
  });

  it("reads every v0.43.2 screen status and drops the retired `unavailable`", async () => {
    for (const [screen, want] of [
      ["used", "used"],
      ["building", "building"],
      ["absent", "absent"],
      ["refused", "refused"],
      ["rootsSupplied", "rootsSupplied"],
      ["failed", "failed"],
      ["unavailable", undefined],
    ] as const) {
      const e = await serve(
        ["suggest", "screen"],
        [
          {
            request: { op: "suggest", word: "q", maxSuggestions: 10, timeoutMs: 1000 },
            response: {
              type: "result",
              op: "suggest",
              word: "q",
              screen,
              results: [{ language: "swh", status: "none", complete: true, suggestions: [] }],
            },
          },
        ],
      );
      const r = await e.suggest("q", { maxSuggestions: 10, timeoutMs: 1000 });
      expect(r.ok && r.value.screen).toBe(want);
    }
  });

  it("ignores a group-level screen and maxEditsApplied: only the reply's own are read", async () => {
    // Hand-written: a real binary never puts these on a group; the wire has them top-level only.
    const e = await serve(
      ["suggest", "screen"],
      [
        {
          request: { op: "suggest", word: "q", maxSuggestions: 10, timeoutMs: 1000 },
          response: {
            type: "result",
            op: "suggest",
            word: "q",
            screen: "used",
            maxEditsApplied: 2,
            results: [
              {
                language: "swh",
                status: "none",
                complete: true,
                suggestions: [],
                screen: "refused",
                maxEditsApplied: 1,
              },
            ],
          },
        },
      ],
    );
    const r = await e.suggest("q", { maxSuggestions: 10, timeoutMs: 1000 });
    expect(r).toMatchObject({ ok: true, value: { screen: "used", maxEditsApplied: 2 } });
  });

  it("maps the script suggestion first with its changes, in the order PanGloss sends it", async () => {
    // The shape of the real v0.42.0 answer for a swh word with a Cyrillic а (probed 2026-12-15).
    const changes = [{ at: 3, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }];
    const e = await serve(
      ["suggest", "screen"],
      [
        {
          request: { op: "suggest", word: "q", maxSuggestions: 10, timeoutMs: 1000 },
          response: {
            type: "result",
            op: "suggest",
            word: "q",
            results: [
              {
                language: "swh",
                status: "suggestions",
                complete: true,
                suggestions: [
                  { word: "kitabu", kind: "script", edits: 0, cost: 0, changes },
                  { word: "kiabu", kind: "edit", edits: 1, cost: 1, changes },
                  { word: "vitabu", kind: "case", edits: 0, cost: 0 },
                ],
              },
            ],
          },
        },
      ],
    );
    expect(await e.suggest("q", { maxSuggestions: 10, timeoutMs: 1000 })).toMatchObject({
      ok: true,
      value: {
        suggestions: [
          { word: "kitabu", kind: "script", edits: 0, changes },
          { word: "kiabu", kind: "edit", edits: 1, changes },
          { word: "vitabu", kind: "case", edits: 0 },
        ],
      },
    });
  });

  it("refuses a suggestion whose changes lack the scripts", async () => {
    const e = await serve(
      ["suggest", "screen"],
      [
        {
          request: { op: "suggest", word: "q", maxSuggestions: 10, timeoutMs: 1000 },
          response: {
            type: "result",
            op: "suggest",
            word: "q",
            results: [
              {
                language: "swh",
                status: "suggestions",
                complete: true,
                suggestions: [
                  {
                    word: "kitabu",
                    kind: "script",
                    edits: 0,
                    changes: [{ at: 3, from: "\u0430", to: "a" }],
                  },
                ],
              },
            ],
          },
        },
      ],
    );
    expect(await e.suggest("q", { maxSuggestions: 10, timeoutMs: 1000 })).toMatchObject({
      ok: false,
    });
  });

  it("maps phonetic suggestions in the returned order, with a numeric cost field ignored", async () => {
    // Hand-written: the wire shape of PanGloss #1168/#1189 (phonetic kind; a required `cost` is coming, #1149).
    const e = await serve(
      ["suggest", "screen"],
      [
        {
          request: { op: "suggest", word: "q", maxSuggestions: 10, timeoutMs: 1000 },
          response: {
            type: "result",
            op: "suggest",
            word: "q",
            results: [
              {
                language: "swh",
                status: "suggestions",
                complete: true,
                suggestions: [
                  { word: "zeta", kind: "phonetic", edits: 3, cost: 2.5 },
                  { word: "alfa", kind: "edit", edits: 1, cost: 1 },
                  { word: "beta", kind: "phonetic", edits: 2, cost: 0.25 },
                ],
              },
            ],
          },
        },
      ],
    );
    expect(await e.suggest("q", { maxSuggestions: 10, timeoutMs: 1000 })).toMatchObject({
      ok: true,
      value: {
        suggestions: [
          { word: "zeta", kind: "phonetic", edits: 3 },
          { word: "alfa", kind: "edit", edits: 1 },
          { word: "beta", kind: "phonetic", edits: 2 },
        ],
      },
    });
  });

  it("still refuses an unknown kind next to phonetic", async () => {
    const e = await serve(
      ["suggest", "screen"],
      [
        {
          request: { op: "suggest", word: "q", maxSuggestions: 10, timeoutMs: 1000 },
          response: {
            type: "result",
            op: "suggest",
            word: "q",
            results: [
              {
                language: "swh",
                status: "suggestions",
                complete: true,
                suggestions: [
                  { word: "a", kind: "phonetic", edits: 1 },
                  { word: "b", kind: "sound", edits: 1 },
                ],
              },
            ],
          },
        },
      ],
    );
    expect(await e.suggest("q", { maxSuggestions: 10, timeoutMs: 1000 })).toMatchObject({
      ok: false,
    });
  });

  it("is not slow with a working screen", async () => {
    const spell = new SpellEngine(await loaded());
    expect(await spell.suggestions("kitbu")).toMatchObject({ slow: false });
  });
});

describe("SpellEngine", () => {
  it("dedupes the words of one ask, batches them, and keeps no verdict", async () => {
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
    expect(calls).toEqual([["a", "b"], ["c"], ["a", "b"], ["c"]]);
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

    const withIt = await serve(
      ["parse", "check", "suggest", "screen"],
      [{ ...suggestEntry, request: { op: "suggest", word: "kitbu", maxSuggestions: 10 } }],
    );
    const asks: string[] = [];
    const counted = new Proxy(withIt, {
      get(target, key) {
        const v = Reflect.get(target, key, target);
        if (key !== "suggest") return typeof v === "function" ? v.bind(target) : v;
        return (w: string, o: never) => {
          asks.push(w);
          return target.suggest(w, o);
        };
      },
    });
    const spell = new SpellEngine(counted);
    const got = await spell.suggestions("kitbu");
    expect(got.kind === "ok" && got.outcome.suggestions.map((s) => s.word)).toEqual([
      "kitabu",
      "kibu",
    ]);
    // Nothing is kept here: a second ask reaches PanGloss (counted), which answers a repeat itself. The one-entry
    // transcript has nothing left to say to it, so the answer here is an error.
    await spell.suggestions("kitbu");
    expect(asks).toEqual(["kitbu", "kitbu"]);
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

describe("SpellEngine.suggestions leaves a word PanGloss refuses to PanGloss (#448)", () => {
  it.each([
    ["a word over 64 characters", "a".repeat(65)],
    ["a word with a space", "kit bu"],
  ])(
    "sends %s and reports PanGloss's bad_request as an error answer, not a throw",
    async (_n, word) => {
      const calls: string[] = [];
      const engine = {
        state: {
          kind: "ready",
          capabilities: ["check", "suggest"],
          grammar: { grammarId: "g", cacheable: true },
        },
        suggest: async (w: string) => {
          calls.push(w);
          return {
            ok: false,
            error: {
              code: "bad_request",
              message: `"word" must be one word of at most 64 characters; it has ${w.length}`,
            },
          };
        },
      } as unknown as PanGlossEngine;
      const got = await new SpellEngine(engine).suggestions(word);
      expect(calls).toEqual([word]);
      expect(got).toMatchObject({ kind: "error", error: { code: "bad_request" } });
    },
  );
});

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

  it("sends the case policy and language set with every ask, keeping no verdict", async () => {
    const { engine, sent } = counting();
    await new SpellEngine(engine).verdicts(["a"]);
    await new SpellEngine(engine, { casePolicy: "exact" }).verdicts(["a"]);
    await new SpellEngine(engine).verdicts(["a"], undefined, ["swh"]);
    await new SpellEngine(engine).verdicts(["a"], undefined, ["swh"]);
    expect(sent.map((s) => s.casePolicy)).toEqual([
      "written-then-lower",
      "exact",
      "written-then-lower",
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

describe("check inputsStamp (PanGloss #1397)", () => {
  const stampA = "a".repeat(64);
  const stampB = "b".repeat(64);

  it("mapCheckReply copies inputsStamp when present and omits it when absent or mistyped", () => {
    const reply = (extra: Record<string, unknown>): ServeResult => ({
      id: "1",
      type: "result",
      op: "check",
      results: [{ status: "accepted" }],
      ...extra,
    });
    expect(mapCheckReply(reply({ inputsStamp: stampA }), 1)).toEqual({
      ok: true,
      value: { verdicts: [{ status: "accepted" }], inputsStamp: stampA },
    });
    const without = mapCheckReply(reply({}), 1);
    expect(without).toEqual({ ok: true, value: { verdicts: [{ status: "accepted" }] } });
    expect(without.ok && "inputsStamp" in without.value).toBe(false);
    const mistyped = mapCheckReply(reply({ inputsStamp: 99 }), 1);
    expect(mistyped.ok && "inputsStamp" in mistyped.value).toBe(false);
  });

  it("ServeEngine.checkStamped and SpellEngine.verdictsStamped carry inputsStamp when present and omit on v0.43.2 replies", async () => {
    const withStamp = await serve(
      ["check"],
      [
        {
          request: { op: "check", checks: [{ word: "ga" }] },
          response: {
            type: "result",
            op: "check",
            results: [{ status: "accepted" }],
            inputsStamp: stampA,
          },
        },
        {
          request: {
            op: "check",
            checks: [{ word: "tada" }],
            casePolicy: "written-then-lower",
          },
          response: {
            type: "result",
            op: "check",
            results: [{ status: "misspelled" }],
            inputsStamp: stampA,
          },
        },
      ],
    );
    expect(await withStamp.checkStamped(["ga"])).toEqual({
      ok: true,
      value: { verdicts: [{ status: "accepted" }], inputsStamp: stampA },
    });
    const stamped = await new SpellEngine(withStamp).verdictsStamped(["tada"]);
    expect(stamped.ok).toBe(true);
    if (stamped.ok) {
      expect(stamped.value.inputsStamp).toBe(stampA);
      expect(stamped.value.verdicts.get("tada")).toEqual({ status: "misspelled" });
    }

    const legacy = await serve(
      ["check"],
      [
        {
          request: { op: "check", checks: [{ word: "ga" }] },
          response: {
            type: "result",
            op: "check",
            results: [{ status: "accepted" }],
          },
        },
      ],
    );
    const legacyReply = await legacy.checkStamped(["ga"]);
    expect(legacyReply).toEqual({ ok: true, value: { verdicts: [{ status: "accepted" }] } });
    expect(legacyReply.ok && "inputsStamp" in legacyReply.value).toBe(false);
  });

  it("SpellEngine.verdictsStamped drops inputsStamp if batches disagree and falls back on check-only mocks", async () => {
    let call = 0;
    const changing = {
      state: { kind: "ready", project: "/p", loadMs: 0, capabilities: ["check"] },
      checkStamped: async (words: string[]) => ({
        ok: true as const,
        value: {
          verdicts: words.map(() => ({ status: "accepted" as const })),
          inputsStamp: call++ === 0 ? stampA : stampB,
        },
      }),
    } as unknown as PanGlossEngine;
    const mixed = await new SpellEngine(changing, { batchSize: 1 }).verdictsStamped(["a", "b"]);
    expect(mixed.ok).toBe(true);
    expect(mixed.ok && "inputsStamp" in mixed.value).toBe(false);

    const legacyStub = {
      state: { kind: "ready", project: "/p", loadMs: 0, capabilities: ["check"] },
      check: async (words: string[]) => ({
        ok: true as const,
        value: words.map(() => ({ status: "misspelled" as const })),
      }),
    } as unknown as PanGlossEngine;
    const fallback = await new SpellEngine(legacyStub).verdictsStamped(["x"]);
    expect(fallback.ok && fallback.value.verdicts.get("x")).toEqual({ status: "misspelled" });
    expect(fallback.ok && "inputsStamp" in fallback.value).toBe(false);
  });
});
