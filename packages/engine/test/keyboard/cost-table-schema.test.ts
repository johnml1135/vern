import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
import { describe, expect, it } from "vitest";
import {
  buildCostTable,
  bundledLayout,
  bundledLayoutIds,
  type KeyboardLayout,
} from "../../src/index.ts";
import { tableKey } from "../../src/keyboard/cost-table.ts";

// Vendored from sillsdev/PanGloss, path docs/formats/cost-table.schema.json, at the revision last changed by commit
// 2fe1116edde13344188d66ad230b408a363c6558 (origin/main was 0b27a907050e43427bf9d755ddd9dad24bb85c41; the file is
// byte-identical at tag v0.39.32, the first release that reads it). Refresh it when PanGloss changes the format.
const schema = JSON.parse(
  readFileSync(new URL("../fixtures/cost-table.schema.json", import.meta.url), "utf8"),
);
// `format: double|uint32` are rustfmt hints, not checkable formats.
const validate = new Ajv({ strict: false, validateFormats: false }).compile(schema);

/** The rules cost-table.md adds to the schema: one-grapheme lowercase NFC keys, costs 0..100, short id and version. */
function extraProblems(t: ReturnType<typeof buildCostTable>): string[] {
  const out: string[] = [];
  const key = (k: string, where: string) => {
    if (tableKey(k) !== k) out.push(`${where}: key ${JSON.stringify(k)}`);
  };
  const cost = (c: number, where: string) => {
    if (!(c >= 0 && c <= 100)) out.push(`${where}: cost ${c}`);
  };
  for (const [a, row] of Object.entries(t.sub)) {
    key(a, "sub");
    for (const [b, c] of Object.entries(row)) {
      key(b, `sub.${a}`);
      cost(c, `sub.${a}.${b}`);
    }
  }
  for (const list of [t.ins, t.del]) {
    for (const [k, c] of Object.entries(list)) {
      key(k, "ins/del");
      cost(c, `ins/del.${k}`);
    }
  }
  if (t.id.length > 128 || t.id === "") out.push("id length");
  if (t.version.length > 128 || t.version === "") out.push("version length");
  return out;
}

describe("generated cost table against PanGloss's schema", () => {
  const ids = bundledLayoutIds();

  it("every bundled layout makes a table the schema and the format notes accept", () => {
    expect(ids.length).toBeGreaterThan(10);
    for (const id of ids) {
      const l = bundledLayout(id);
      if (!l) throw new Error(`no layout ${id}`);
      const t = buildCostTable(l);
      expect(validate(t), `${id}: ${JSON.stringify(validate.errors)}`).toBe(true);
      expect(extraProblems(t), id).toEqual([]);
      expect(t.schema).toBe("pangloss.costTable");
      expect(t.schemaVersion).toBe(1);
    }
  });

  it("refuses the old table shape, so the test would have caught #301", () => {
    const t = { ...buildCostTable(bundledLayout("fr-windows") as KeyboardLayout) } as Record<
      string,
      unknown
    >;
    delete t.schemaVersion;
    expect(validate(t)).toBe(false);
  });

  it("drops non-letters, lowercases, NFC-normalises and keeps the lower cost of merged keys", () => {
    const layout: KeyboardLayout = {
      id: "t",
      name: "T",
      version: "1",
      source: "user",
      layers: {
        base: { D01: "q", D02: "w", D03: "e", E01: "1", D04: "é" },
        shift: { D01: "Q", D02: "W", D03: "E", E01: "!", D04: "É" },
      },
    };
    const t = buildCostTable(layout);
    expect(validate(t)).toBe(true);
    expect(extraProblems(t)).toEqual([]);
    for (const k of [...Object.keys(t.ins), ...Object.keys(t.sub)]) {
      expect(k).toBe(k.normalize("NFC").toLowerCase());
      expect([
        ...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(k),
      ]).toHaveLength(1);
    }
    expect(t.ins["1"]).toBe(0.6); // symbols and digits are valid keys and are kept
    expect(t.ins["!"]).toBe(0.6);
    expect(t.ins.e).toBe(0.6);
    expect(t.ins["é"]).toBe(0.6); // e + combining acute, NFC
    // q-W layer switch (0.6) and q-w neighbour (0.5) are one entry; the cheaper wins.
    expect(t.sub.q?.w).toBe(0.5);
  });

  it("tableKey keeps symbols, modifier letters and dotted i, and drops what is not one grapheme", () => {
    expect(tableKey("A")).toBe("a");
    expect(tableKey("é")).toBe("é");
    expect(tableKey("1")).toBe("1");
    expect(tableKey("'")).toBe("'");
    expect(tableKey("\u02bb")).toBe("\u02bb");
    expect(tableKey("\u0130")).toBe("i\u0307");
    expect(tableKey("ab")).toBeUndefined();
  });

  it("tableKey drops the Tamil keys PanGloss refuses: a lone vowel sign and au (#405 Copy suggestion on Tamil)", () => {
    expect(tableKey("\u0bca")).toBeUndefined();
    expect(tableKey("\u0bc6")).toBeUndefined();
    expect(tableKey("\u0b94")).toBeUndefined();
    expect(tableKey("\u0b95")).toBe("\u0b95");
  });

  it("the bundled Tamil layout builds a table of keys PanGloss accepts", () => {
    const layout = bundledLayout("ta-windows");
    expect(layout).toBeDefined();
    const t = buildCostTable(layout as NonNullable<typeof layout>);
    for (const k of [
      ...Object.keys(t.sub),
      ...Object.keys(t.ins ?? {}),
      ...Object.keys(t.del ?? {}),
    ])
      expect(tableKey(k), JSON.stringify(k)).toBe(k);
    expect(Object.keys(t.ins ?? {})).not.toContain("\u0b94");
  });
});
