import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  type CostTable,
  FakeEngine,
  type KeyboardCostTableRequest,
  mapKeyboardCostTable,
  type PanGlossEngine,
  ServeEngine,
  SpellEngine,
  type SuggestOptions,
} from "../../src/index.ts";

const fake = fileURLToPath(new URL("../../src/fake-pangloss.ts", import.meta.url));
const dirs: string[] = [];
const engines: ServeEngine[] = [];
afterEach(async () => {
  await Promise.all(engines.splice(0).map((e) => e.dispose()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const table: CostTable = {
  schema: "pangloss.costTable",
  schemaVersion: 1,
  id: "cldr:fr-t-k0-windows@42",
  version: "42+cost1",
  source: "cldr:fr-t-k0-windows",
  defaultCosts: { sub: 1, ins: 1, del: 1, trans: 1 },
  sub: { a: { z: 0.5 } },
  ins: { a: 0.6 },
  del: { a: 0.6 },
  trans: {},
};
const answer = {
  type: "result",
  op: "keyboardCostTable",
  costTable: table,
  layout: "fr-windows",
  layoutName: "French",
  chosenBy: "language",
  uncertain: false,
};
const suggested = {
  type: "result",
  op: "suggest",
  word: "kitbu",
  results: [
    {
      language: "swh",
      status: "suggestions",
      suggestions: [{ word: "kitabu", kind: "edit", edits: 1 }],
      complete: true,
      candidatesTried: 1,
      verified: 1,
    },
  ],
};

interface Entry {
  request: object;
  response: object;
}

// Hand-written in the shape of PanGloss v0.44.0's serve-protocol.md (`keyboardCostTable`).
async function serve(
  entries: Entry[],
  capabilities = ["parse", "check", "suggest", "keyboardCostTable"],
) {
  const dir = mkdtempSync(join(tmpdir(), "vern-kbd-op-"));
  dirs.push(dir);
  const path = join(dir, "t.jsonl");
  const lines = [
    { type: "transcript", pin: "v0.44.0", schema: "pangloss.serve", schemaVersion: 4 },
    {
      type: "ready",
      schema: "pangloss.serve",
      schemaVersion: 4,
      loadMs: 1,
      diagnostics: [],
      grammarId: "pg1:aa:bb:0.44.0+0123456789ab",
      configHash: "cc",
      capabilities,
    },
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

describe("keyboardCostTable op", () => {
  it("asks for a language and reads the table, the layout and who chose it", async () => {
    const e = await serve([
      { request: { op: "keyboardCostTable", language: "fr" }, response: answer },
    ]);
    const r = await e.keyboardCostTable({ language: "fr" });
    expect(r).toEqual({
      ok: true,
      value: {
        costTable: table,
        layout: "fr-windows",
        layoutName: "French",
        chosenBy: "language",
        uncertain: false,
      },
    });
  });

  it("asks for an explicit layout, which is the only way to US QWERTY", async () => {
    const e = await serve([
      {
        request: { op: "keyboardCostTable", layout: "en-windows" },
        response: { ...answer, layout: "en-windows", layoutName: "US", chosenBy: "layout" },
      },
    ]);
    const r = await e.keyboardCostTable({ layout: "en-windows" });
    expect(r.ok && r.value).toMatchObject({ layout: "en-windows", chosenBy: "layout" });
  });

  it("sends a Keyman keyboard with its id and version and reads what the .kmx reader recovered", async () => {
    const kmx = Buffer.from("KXTS fake").toString("base64");
    const e = await serve([
      {
        request: { op: "keyboardCostTable", kmx, keyboardId: "sil_ipa", keyboardVersion: "1.2" },
        response: {
          ...answer,
          layout: "keyman:sil_ipa",
          layoutName: "keyman:sil_ipa",
          chosenBy: "kmx",
          kmx: {
            keysRecovered: 0,
            keysNotRecovered: 0,
            layersRecovered: [],
            layersNotRecovered: ["base", "shift", "altgr", "altgr-shift"],
            deadkeyRules: 3,
            contextRules: 40,
            otherSkippedRules: 0,
            notes: ["every rule needs earlier keystrokes: a sequence-driven keyboard"],
          },
        },
      },
    ]);
    const r = await e.keyboardCostTable({ kmx, keyboardId: "sil_ipa", keyboardVersion: "1.2" });
    expect(r.ok && r.value.kmx?.keysRecovered).toBe(0);
    expect(r.ok && r.value.kmx?.notes[0]).toContain("sequence-driven");
  });

  it("returns unknown_keyboard for a language with no layout, as an answer", async () => {
    const e = await serve([
      {
        request: { op: "keyboardCostTable", language: "sw" },
        response: {
          type: "error",
          code: "unknown_keyboard",
          field: "language",
          message: "no keyboard layout is mapped for sw",
        },
      },
    ]);
    const r = await e.keyboardCostTable({ language: "sw" });
    expect(r).toMatchObject({ ok: false, error: { code: "unknown_keyboard" } });
    // The engine is still usable.
    expect(e.state.kind).toBe("ready");
  });

  it("never sends an empty request (PanGloss would answer US QWERTY) or two inputs", async () => {
    const e = await serve([]); // the transcript holds no keyboardCostTable entry: sending one would fail differently
    const none = await e.keyboardCostTable({} as unknown as KeyboardCostTableRequest);
    expect(none).toMatchObject({ ok: false, error: { code: "bad_request" } });
    const two = await e.keyboardCostTable({
      layout: "fr-windows",
      language: "fr",
    } as unknown as KeyboardCostTableRequest);
    expect(two).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });

  it("checks values, not keys: undefined, empty or missing fields never serialize as {}", async () => {
    const e = await serve([]);
    for (const bad of [
      { layout: undefined },
      { language: "" },
      { layout: "fr-windows", language: undefined, kmx: undefined },
      { kmx: "AAAA" },
      { kmx: "AAAA", keyboardId: "k", keyboardVersion: "" },
    ])
      expect(
        await e.keyboardCostTable(bad as unknown as KeyboardCostTableRequest),
        JSON.stringify(bad),
      ).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });

  it("is unsupported_op where ready does not list it (a wasm build, an older PanGloss)", async () => {
    const e = await serve([], ["parse", "check", "suggest"]);
    const r = await e.keyboardCostTable({ language: "fr" });
    expect(r).toMatchObject({ ok: false, error: { code: "unsupported_op" } });
  });

  it("refuses a reply that is not a pangloss.costTable/1, and one missing a field", () => {
    const reply = (over: object) => ({ id: "1", ...answer, ...over }) as never;
    expect(mapKeyboardCostTable(reply({ costTable: { ...table, schemaVersion: 2 } })).ok).toBe(
      false,
    );
    expect(mapKeyboardCostTable(reply({ chosenBy: "guess" })).ok).toBe(false);
    expect(mapKeyboardCostTable(reply({ uncertain: undefined })).ok).toBe(false);
    expect(mapKeyboardCostTable(reply({ kmx: { keysRecovered: "many" } })).ok).toBe(false);
    expect(mapKeyboardCostTable(reply({})).ok).toBe(true);
  });

  it("is sent to suggest unchanged", async () => {
    const e = await serve([
      { request: { op: "suggest", word: "kitbu", costTable: table }, response: suggested },
    ]);
    const r = await e.suggest("kitbu", { costTable: table });
    expect(r.ok).toBe(true); // the transcript has an entry only for a request carrying the table
  });
});

describe("FakeEngine keyboardCostTable", () => {
  const data = {
    analyses: {},
    known: [],
    keyboards: [
      { layout: "fr-windows", layoutName: "French", languages: ["fr"] },
      { layout: "pt-abnt2", layoutName: "Portuguese", languages: ["pt"], uncertain: true },
      { layout: "en-windows", layoutName: "US" },
    ],
  };
  const load = async (d: ConstructorParameters<typeof FakeEngine>[0] = data) => {
    const e = new FakeEngine(d);
    await e.loadProject("/p");
    return e;
  };

  it("lists the op and maps a language, falling from region to language", async () => {
    const e = await load();
    expect(e.state.kind === "ready" && e.state.capabilities).toContain("keyboardCostTable");
    const r = await e.keyboardCostTable({ language: "fr-CA" });
    expect(r.ok && r.value).toMatchObject({ layout: "fr-windows", chosenBy: "language" });
    const pt = await e.keyboardCostTable({ language: "pt" });
    expect(pt.ok && pt.value.uncertain).toBe(true);
  });

  it("answers unknown_keyboard for a language or layout nothing maps", async () => {
    const e = await load();
    const sw = await e.keyboardCostTable({ language: "sw" });
    expect(sw).toMatchObject({ ok: false, error: { code: "unknown_keyboard" } });
    const zz = await e.keyboardCostTable({ layout: "zz-windows" });
    expect(zz).toMatchObject({ ok: false, error: { code: "unknown_keyboard" } });
    expect(e.keyboardCalls).toHaveLength(2);
  });

  it("is unsupported_op without keyboards", async () => {
    const e = await load({ analyses: {}, known: [] });
    expect(await e.keyboardCostTable({ language: "fr" })).toMatchObject({
      ok: false,
      error: { code: "unsupported_op" },
    });
  });
});

describe("SpellEngine with a keyboard table", () => {
  const spellWith = (costTable: (lang: string | undefined) => Promise<CostTable | undefined>) => {
    const calls: (SuggestOptions | undefined)[] = [];
    const engine = {
      state: { kind: "idle" },
      async suggest(_w: string, opts?: SuggestOptions) {
        calls.push(opts);
        return { ok: true, value: { status: "none", suggestions: [], complete: true } };
      },
    } as unknown as PanGlossEngine;
    return { calls, spell: new SpellEngine(engine, { costTable }) };
  };

  it("waits for the table of the first language, then sends it unchanged", async () => {
    const asked: (string | undefined)[] = [];
    const { calls, spell } = spellWith(async (lang) => {
      asked.push(lang);
      await new Promise((r) => setTimeout(r, 5));
      return table;
    });
    await spell.suggestions("kitbu", undefined, ["fr", "sw"]);
    expect(asked).toEqual(["fr"]);
    expect(calls[0]?.costTable).toBe(table);
  });

  it("sends none when there is none, and nothing when cancelled while it waits", async () => {
    const { calls, spell } = spellWith(async () => undefined);
    await spell.suggestions("kitbu", undefined, ["sw"]);
    expect(calls[0]?.costTable).toBeUndefined();
    const ac = new AbortController();
    const slow = spellWith(async () => {
      ac.abort();
      return table;
    });
    expect(await slow.spell.suggestions("kitbu", ac.signal, ["fr"])).toEqual({ kind: "stopped" });
    expect(slow.calls).toHaveLength(0);
  });
});
