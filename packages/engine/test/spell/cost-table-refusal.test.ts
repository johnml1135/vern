import { describe, expect, it } from "vitest";
import {
  type CostTable,
  CostTableRefusals,
  type PanGlossEngine,
  refusedByPanGloss,
  SpellEngine,
  type SuggestOptions,
  withoutKeys,
} from "../../src/index.ts";

// U+0B94 (Tamil au) and U+0BCA (two marks) are refused by PanGloss today (sillsdev/PanGloss#1313); a lone U+0BC6 is not.
const AU = "ஔ";
const O = "ொ";
const E = "ெ";
const KA = "க";

const table: CostTable = {
  schema: "pangloss.costTable",
  schemaVersion: 1,
  id: "cldr:ta-windows",
  version: "42",
  source: "cldr:ta-windows",
  defaultCosts: { sub: 1, ins: 1, del: 1, trans: 1 },
  sub: { [KA]: { [AU]: 0.5, [E]: 0.5 }, [AU]: { [KA]: 0.5 }, [O]: { [KA]: 0.5 } },
  ins: { [AU]: 0.4, [KA]: 0.4, [E]: 0.4 },
  del: { [KA]: 0.4, [O]: 0.4 },
  trans: {},
};

const keysOf = (t: CostTable | undefined) =>
  new Set([
    ...Object.keys(t?.sub ?? {}),
    ...Object.values(t?.sub ?? {}).flatMap((r) => Object.keys(r)),
    ...Object.keys(t?.ins ?? {}),
    ...Object.keys(t?.del ?? {}),
  ]);

/** A PanGloss that refuses a table holding any of `bad`, naming the first one it meets (or no key when `silent`). */
function stub(bad: string[], silent = false) {
  const asked: (CostTable | undefined)[] = [];
  const engine = {
    state: { kind: "idle" },
    async suggest(_w: string, o: SuggestOptions) {
      asked.push(o.costTable);
      const hit = [...keysOf(o.costTable)].find((k) => bad.includes(k));
      if (hit)
        return {
          ok: false as const,
          error: {
            code: "bad_request",
            message: silent
              ? "costTable is invalid"
              : `"costTable.sub.x.${hit}" key "${hit}" must be one lowercase grapheme in NFC (a base character and its combining marks)`,
          },
        };
      return {
        ok: true as const,
        value: { status: "suggestions", suggestions: [], complete: true },
      };
    },
  } as unknown as PanGlossEngine;
  return { engine, asked };
}

function spell(engine: PanGlossEngine, cache: CostTableRefusals, logs: string[]) {
  return new SpellEngine(engine, { cache, costTable: () => table, log: (l) => logs.push(l) });
}

describe("a cost table PanGloss refuses a key of", () => {
  it("is sent whole first, then without exactly the keys the refusal names, and answers", async () => {
    const { engine, asked } = stub([AU, O]);
    const logs: string[] = [];
    const r = await spell(engine, new CostTableRefusals(), logs).suggestions("w", undefined, [
      "ta",
    ]);
    expect(r.kind).toBe("ok");
    expect(keysOf(asked[0])).toEqual(new Set([KA, AU, E, O]));
    const last = asked[asked.length - 1];
    expect(keysOf(last)).toEqual(new Set([KA, E]));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain(AU);
    expect(logs[0]).toContain(O);
    expect(logs[0]).toContain("PanGloss#1313");
  });

  it("is remembered for the session: the next word is sent without the keys and nothing is said again", async () => {
    const { engine, asked } = stub([AU, O]);
    const logs: string[] = [];
    const cache = new CostTableRefusals();
    await spell(engine, cache, logs).suggestions("w1", undefined, ["ta"]);
    const before = asked.length;
    await spell(engine, cache, logs).suggestions("w2", undefined, ["ta"]);
    expect(asked.length).toBe(before + 1);
    expect(keysOf(asked[before])).toEqual(new Set([KA, E]));
    expect(logs).toHaveLength(1);
  });

  it("with no key named drops only the keys PanGloss's rule refuses, never a lone U+0BC6", async () => {
    const { engine, asked } = stub([AU, O], true);
    const logs: string[] = [];
    const r = await spell(engine, new CostTableRefusals(), logs).suggestions("w", undefined, [
      "ta",
    ]);
    expect(r.kind).toBe("ok");
    expect(keysOf(asked[asked.length - 1])).toEqual(new Set([KA, E]));
  });

  it("drops nothing when it is not refused", async () => {
    const { engine, asked } = stub([]);
    const logs: string[] = [];
    await spell(engine, new CostTableRefusals(), logs).suggestions("w", undefined, ["ta"]);
    expect(asked).toHaveLength(1);
    expect(keysOf(asked[0])).toEqual(new Set([KA, AU, E, O]));
    expect(logs).toEqual([]);
  });

  it("gives up with PanGloss's error when the refusal names nothing the rule knows", async () => {
    const { engine } = stub([KA], true);
    const r = await spell(engine, new CostTableRefusals(), []).suggestions("w", undefined, ["ta"]);
    expect(r.kind).toBe("error");
  });
});

describe("refusedByPanGloss and withoutKeys", () => {
  it("name the keys with a spacing mark after the first character, and take them out everywhere", () => {
    expect(refusedByPanGloss(table)).toEqual(new Set([AU, O]));
    const cut = withoutKeys(table, new Set([AU, O]));
    expect(keysOf(cut)).toEqual(new Set([KA, E]));
    expect(cut.sub[KA]).toEqual({ [E]: 0.5 });
  });
});
