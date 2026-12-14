import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCostTable,
  bundledLayout,
  type CostTable,
  describeHasCostTable,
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

async function serve(
  capabilities: string[],
  request: object,
  costTable = false,
): Promise<ServeEngine> {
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
    ...(costTable ? { costTable } : {}),
  });
  engines.push(e);
  expect(await e.loadProject(path)).toEqual({ ok: true, value: undefined });
  return e;
}

describe("costTable on suggest", () => {
  it("is read from a real v0.39.32 --describe, which lists it outside ready.capabilities", () => {
    const real = JSON.parse(
      readFileSync(new URL("../fixtures/describe-0.39.32-suggest.json", import.meta.url), "utf8"),
    );
    expect(describeHasCostTable(real)).toBe(true);
    expect(describeHasCostTable({})).toBe(false);
    expect(describeHasCostTable(null)).toBe(false);
    expect(describeHasCostTable({ interfaces: { serveOps: { suggest: { maxCost: {} } } } })).toBe(
      false,
    );
    const v2 = structuredClone(real);
    v2.interfaces.serveOps.suggest.costTable.schemaVersion = 2;
    expect(describeHasCostTable(v2)).toBe(false);
  });

  it("is sent when --describe says suggest takes it", async () => {
    const e = await serve(
      ["parse", "check", "suggest"],
      { op: "suggest", word: "kitbu", costTable: table },
      true,
    );
    const r = await e.suggest("kitbu", { costTable: table });
    expect(JSON.stringify(r).slice(0, 300)).toContain('"ok":true');
  });

  it("is not sent when --describe does not say it", async () => {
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
