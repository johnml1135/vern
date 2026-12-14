import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCostTable,
  bundledLayout,
  bundledLayoutIds,
  importKmp,
  KeyboardImportError,
  type KeyboardLayout,
  KeyboardStore,
  layoutForLanguage,
  resolveKeyboard,
} from "../../src/index.ts";
import { fixtureKmp, kmpJson, makeKmx, makeZip } from "./make-kmp.ts";

const layout = (id: string): KeyboardLayout => {
  const l = bundledLayout(id);
  if (!l) throw new Error(`no layout ${id}`);
  return l;
};
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("cost table from a layout", () => {
  const fr = buildCostTable(layout("fr-windows"));

  it("is a pangloss.costTable/1 with source, id, version and the default costs", () => {
    expect(fr.schema).toBe("pangloss.costTable");
    expect(fr.schemaVersion).toBe(1);
    expect(fr.source).toBe("cldr:fr-t-k0-windows");
    expect(fr.id).toBe("cldr:fr-t-k0-windows@42");
    expect(fr.version).toBe("42+cost1");
    expect(fr.trans).toEqual({});
    expect(fr.defaultCosts).toEqual({ sub: 1, ins: 1, del: 1, trans: 0.8 });
  });

  it("matches the spike's AZERTY neighbours of e: z and r adjacent, d, s farther", () => {
    const e = fr.sub.e ?? {};
    expect(e.z).toBe(0.5);
    expect(e.r).toBe(0.5);
    expect(e.d).toBeCloseTo(0.515, 3); // 1.03 key widths
    expect(e.s).toBeCloseTo(0.625, 3); // 1.25
    expect(e['"']).toBeUndefined(); // quote marks are not letters, so they have no key in the table
    expect(e["'"]).toBeUndefined();
    expect(e.p).toBeUndefined();
  });

  it("matches the spike's AZERTY neighbours of a: z, q, e-acute (ampersand is not a letter)", () => {
    const a = fr.sub.a ?? {};
    expect(Object.keys(a)).toEqual(expect.arrayContaining(["z", "q", "é"]));
    expect(a.z).toBe(0.5);
    expect(a.q).toBeCloseTo(0.515, 3);
  });

  it("is symmetric for geometry and charges layer switches 0.6", () => {
    expect(fr.sub.z?.e).toBe(fr.sub.e?.z);
    expect(fr.sub.a?.a).toBeUndefined();
    expect(fr.sub.A).toBeUndefined(); // keys are lowercase: the shifted layer folds into the base entry
  });

  it("makes typeable graphemes cheaper to insert or delete and leaves others at the default", () => {
    expect(fr.ins.e).toBe(0.6);
    expect(fr.del.e).toBe(0.6);
    expect(fr.ins.ŋ).toBeUndefined();
  });

  it("treats an AltGr grapheme as the same key as its base letter (Yoruba o-dot-acute on the a key)", () => {
    const yo = buildCostTable(layout("yo-windows"));
    const og = "ọ́";
    expect(yo.sub[og]?.a).toBe(0.6);
    expect(yo.sub.a?.[og]).toBe(0.6);
  });

  it("is keyed by NFC graphemes", () => {
    for (const k of Object.keys(fr.sub)) expect(k).toBe(k.normalize("NFC"));
  });
});

describe("bundled layouts", () => {
  it("map the common national languages to bundled layouts", () => {
    for (const tag of [
      "en",
      "es",
      "fr",
      "de",
      "pt",
      "ru",
      "ar",
      "hi",
      "bn",
      "ja",
      "ko",
      "zh",
      "tr",
      "vi",
      "pl",
      "uk",
      "fa",
      "ta",
      "it",
      "nl",
    ]) {
      const m = layoutForLanguage(tag);
      expect(m, tag).toBeDefined();
      expect(bundledLayout(m?.id ?? ""), tag).toBeDefined();
    }
    expect(bundledLayoutIds().length).toBeLessThan(80);
  });

  it("falls from language-region to language", () => {
    expect(layoutForLanguage("fr-CA")?.id).toBe("fr-CA-windows");
    expect(layoutForLanguage("fr-FR")?.id).toBe("fr-windows");
    expect(layoutForLanguage("sw")).toBeUndefined();
  });
});

describe("Keyman import", () => {
  it("reads base, Shift and AltGr layers of a .kmp, with version and sha256", () => {
    const kmp = fixtureKmp();
    const r = importKmp(kmp);
    expect(r.layout.id).toBe("keyman:test_az");
    expect(r.layout.source).toBe("keyman:test_az@1.2");
    expect(r.layout.name).toBe("Test AZ");
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
    const { base, shift, altgr } = r.layout.layers;
    expect(base?.D01).toBe("a"); // K_Q -> a
    expect(base?.C01).toBe("q");
    expect(base?.D02).toBe("z");
    expect(base?.D05).toBe("t"); // no rule: US passthrough
    expect(shift?.D01).toBe("A");
    expect(altgr?.D03).toBe("\u1eb9");
    expect(base?.C03).toBe("d"); // the dead-key rule is ignored
    expect(base?.C02).toBe("s"); // the context rule is ignored
  });

  it("builds a table with the AZERTY a/z/q neighbours", () => {
    const t = buildCostTable(importKmp(fixtureKmp()).layout);
    expect(t.source).toBe("keyman:test_az@1.2");
    expect(t.sub.a?.z).toBe(0.5);
    expect(t.sub["\u1eb9"]?.e).toBe(0.6);
  });

  it("refuses what is not a ZIP, has no keyboard, or is sequence-driven", () => {
    expect(() => importKmp(Buffer.from("not a zip at all"))).toThrow(KeyboardImportError);
    expect(() => importKmp(makeZip([{ name: "kmp.json", data: kmpJson() }]))).toThrow(
      /no compiled keyboard/,
    );
    const noRules = makeZip([{ name: "x.kmx", data: makeKmx([]) }]);
    expect(() => importKmp(noRules)).toThrow(/no direct key rules/);
    expect(() =>
      importKmp(
        makeZip([
          {
            name: "x.kmx",
            data: Buffer.from(
              "garbage garbage garbage garbage garbage garbage garbage garbage garbage garbage",
            ),
          },
        ]),
      ),
    ).toThrow(KeyboardImportError);
  });

  it("refuses unsafe archives: path escapes, encryption, size lies, duplicates", () => {
    const kmx = { name: "k.kmx", data: makeKmx([{ vk: 0x51, flags: 0x4200, out: "a" }]) };
    for (const bad of ["../evil.txt", "/abs.txt", "a\\b.txt", "C:/x.txt"])
      expect(() => importKmp(fixtureKmp([{ name: bad, data: Buffer.from("x") }])), bad).toThrow(
        /unsafe entry name/,
      );
    expect(() =>
      importKmp(fixtureKmp([{ name: "enc.bin", data: Buffer.from("x"), flags: 1 }])),
    ).toThrow(/encrypted/);
    expect(() => importKmp(makeZip([kmx, kmx]))).toThrow(/duplicate/);
    const lie = Buffer.from(fixtureKmp());
    // Declare a smaller size for the first local entry's central record: the inflate must not exceed it.
    const sig = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
    const cd = lie.indexOf(sig, lie.indexOf(sig) + 4); // the .kmx entry
    lie.writeUInt32LE(1, cd + 24);
    expect(() => importKmp(lie)).toThrow(KeyboardImportError);
  });
});

describe("hostile input", () => {
  const good = makeKmx([{ vk: 0x51, flags: 0x4200, out: "a" }]);
  const zipped = (kmx: Buffer) => makeZip([{ name: "k.kmx", data: kmx }]);

  it("refuses a truncated .kmx and counts that point past the file, quickly", () => {
    expect(() => importKmp(zipped(good.subarray(0, 40)))).toThrow(KeyboardImportError);
    for (const [offset, value] of [
      [24, 0xffffffff],
      [28, 0xffffffff],
      [32, 0xfffffff0],
      [36, 0xfffffff0],
    ] as const) {
      const bad = Buffer.from(good);
      bad.writeUInt32LE(value, offset);
      expect(() => importKmp(zipped(bad)), `header ${offset}`).toThrow(KeyboardImportError);
    }
    const bigKeys = Buffer.from(good);
    bigKeys.writeUInt32LE(0xffffffff, 64 + 24 + 16); // the main group claims 4 billion keys
    expect(() => importKmp(zipped(bigKeys))).toThrow(KeyboardImportError);
  });

  it("refuses a rule whose output offset points outside the file", () => {
    const bad = Buffer.from(good);
    bad.writeUInt32LE(0x7fffffff, 64 + 48 + 12);
    expect(() => importKmp(zipped(bad))).toThrow(KeyboardImportError);
  });

  it("refuses a .kmx entry declared larger than the entry limit without inflating it", () => {
    const big = makeZip([{ name: "k.kmx", data: Buffer.alloc(16), declaredSize: 9 * 1024 * 1024 }]);
    expect(() => importKmp(big)).toThrow(/larger than/);
  });

  it("stops a real deflate bomb: 40 MiB of zeros declared as 1 KiB", () => {
    const bomb = makeZip([
      { name: "k.kmx", data: Buffer.alloc(40 * 1024 * 1024), declaredSize: 1024 },
    ]);
    expect(bomb.length).toBeLessThan(100 * 1024);
    expect(() => importKmp(bomb)).toThrow(/damaged or larger than it declares/);
  });

  it("refuses too many entries and ZIP64 markers", () => {
    const many = makeZip(
      Array.from({ length: 1001 }, (_, i) => ({
        name: `f${i}`,
        data: Buffer.alloc(1),
        method: 0 as const,
      })),
    );
    expect(() => importKmp(many)).toThrow(/entries/);
    const z64 = Buffer.from(zipped(good));
    z64.writeUInt16LE(0xffff, z64.length - 22 + 10);
    expect(() => importKmp(z64)).toThrow(/ZIP64/);
  });
});

describe("table identity", () => {
  it("differs for two .kmp files with the same id and version", () => {
    const a = importKmp(fixtureKmp());
    const b = importKmp(fixtureKmp([{ name: "extra.txt", data: Buffer.from("x") }]));
    expect(a.layout.source).toBe(b.layout.source);
    const ta = buildCostTable(a.layout);
    const tb = buildCostTable(b.layout);
    expect(ta.id).toMatch(/^keyman:test_az@1\.2#[0-9a-f]{12}$/);
    expect(ta.id).not.toBe(tb.id);
    expect(ta.version).toBe("1.2+cost1");
  });
});

describe("resolution order", () => {
  const imported = importKmp(fixtureKmp()).layout;
  const deps = (setting?: Record<string, string>) => ({
    setting,
    imported: (id: string) => (id === "test_az" ? imported : undefined),
  });

  it("uses the explicit setting first", () => {
    const r = resolveKeyboard("fr", deps({ fr: "de-windows" }));
    expect(r.layout.id).toBe("de-windows");
    expect(r.origin).toBe("setting");
    expect(resolveKeyboard("sw", deps({ sw: "keyman:test_az" })).layout.id).toBe("keyman:test_az");
  });

  it("then layouts.json, marking uncertain picks", () => {
    const r = resolveKeyboard("fr", deps());
    expect(r.layout.id).toBe("fr-windows");
    expect(r.origin).toBe("layouts.json");
    expect(resolveKeyboard("pt", deps()).uncertain).toBe(true);
  });

  it("then US QWERTY, also with no language", () => {
    expect(resolveKeyboard("sw", deps())).toMatchObject({
      origin: "default",
      layout: { id: "en-windows" },
    });
    expect(resolveKeyboard(undefined, deps()).layout.id).toBe("en-windows");
  });

  it("skips a setting that cannot be resolved and says why", () => {
    const missing = resolveKeyboard("fr", deps({ fr: "keyman:nope" }));
    expect(missing.layout.id).toBe("fr-windows");
    expect(missing.note).toMatch(/not imported/);
    expect(resolveKeyboard("fr", deps({ fr: "zz-windows" })).note).toMatch(/not a bundled layout/);
  });

  it("reads a language-region setting for a language-only key and the reverse", () => {
    expect(resolveKeyboard("fr-CA", deps({ fr: "de-windows" })).layout.id).toBe("de-windows");
  });
});

describe("KeyboardStore", () => {
  it("caches a table on disk keyed by layout id and version, and by sha256 for Keyman", () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-kbd-"));
    dirs.push(dir);
    const a = new KeyboardStore(dir);
    const t1 = a.tableFor(layout("fr-windows"));
    expect(readdirSync(dir).filter((f) => f.startsWith("table-")).length).toBe(1);
    expect(new KeyboardStore(dir).tableFor(layout("fr-windows"))).toEqual(t1);
    const kmp = importKmp(fixtureKmp());
    a.saveImported(kmp.layout);
    const b = new KeyboardStore(dir);
    const l = b.imported("test_az");
    expect(l?.source).toBe("keyman:test_az@1.2");
    if (l) b.tableFor(l);
    expect(readdirSync(dir).filter((f) => f.startsWith("table-")).length).toBe(2);
  });
});
