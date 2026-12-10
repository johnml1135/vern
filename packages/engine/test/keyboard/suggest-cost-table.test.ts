import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCostTable,
  bundledLayout,
  COST_TABLE_CAPABILITY,
  type CostTable,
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

// Hand-written: PanGloss v0.39.25 does not list `suggest.costTable` (PanGloss #1058) and would refuse the field as
// an unknown one, so a real binary cannot answer these requests yet; re-record when a release lists it.
const table = buildCostTable(bundledLayout("fr-windows") ?? (undefined as never));
const response = {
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

async function serve(capabilities: string[], request: object): Promise<ServeEngine> {
  const dir = mkdtempSync(join(tmpdir(), "vern-kbd-suggest-"));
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
      grammarId: "pg1:aa:bb:0.39.99+0123456789ab",
      configHash: "cc",
      capabilities,
    },
    { request, response },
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

describe("costTable on suggest", () => {
  it("is sent when the server advertises it", async () => {
    const e = await serve(["parse", "check", "suggest", COST_TABLE_CAPABILITY], {
      op: "suggest",
      word: "kitbu",
      costTable: table,
    });
    const r = await e.suggest("kitbu", { costTable: table });
    expect(JSON.stringify(r).slice(0, 300)).toContain('"ok":true');
  });

  it("is not sent when the server does not advertise it", async () => {
    const e = await serve(["parse", "check", "suggest"], { op: "suggest", word: "kitbu" });
    const r = await e.suggest("kitbu", { costTable: table });
    expect(r.ok).toBe(true); // the transcript has no entry with a costTable, so sending it would fail
  });

  it("SpellEngine asks for the table of the first language and keys its cache on the table", async () => {
    const calls: { opts: SuggestOptions | undefined }[] = [];
    const engine = {
      state: { kind: "idle" },
      async suggest(_w: string, opts?: SuggestOptions) {
        calls.push({ opts });
        return { ok: true, value: { status: "none", suggestions: [], complete: true } };
      },
    } as unknown as PanGlossEngine;
    const asked: (string | undefined)[] = [];
    let current: CostTable | undefined = table;
    const spell = new SpellEngine(engine, {
      costTable: (lang) => {
        asked.push(lang);
        return current;
      },
    });
    await spell.suggestions("kitbu", undefined, ["fr", "sw"]);
    expect(asked).toEqual(["fr"]);
    expect(calls[0]?.opts?.costTable).toBe(table);
    current = undefined;
    await spell.suggestions("kitbu", undefined, ["fr", "sw"]);
    expect(calls).toHaveLength(2); // a different table (none) is a different cache entry
    expect(calls[1]?.opts?.costTable).toBeUndefined();
  });
});
