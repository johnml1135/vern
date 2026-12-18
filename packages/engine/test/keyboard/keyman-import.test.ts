import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { importKmp, KeyboardImportError, KeyboardStore, KMX_MAX_BYTES } from "../../src/index.ts";
import { FIXTURE_RULES, fixtureKmp, kmpJson, makeKmx, makeZip } from "./make-kmp.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// Vern unzips the .kmp and reads `kmp.json`; the .kmx is read by PanGloss (`keyboardCostTable`, `kmx`), so what
// is checked here is the package: its metadata, the untouched keyboard bytes, and a hostile ZIP.
describe("Keyman package import", () => {
  it("returns the keyboard's bytes untouched, with id, name, version and the package sha256", () => {
    const r = importKmp(fixtureKmp());
    expect(r.id).toBe("test_az");
    expect(r.name).toBe("Test AZ");
    expect(r.version).toBe("1.2");
    expect(r.file).toBe("test_az.kmx");
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.kmx.equals(makeKmx(FIXTURE_RULES))).toBe(true);
  });

  it("tells two packages with one id and version apart by sha256", () => {
    const a = importKmp(fixtureKmp());
    const b = importKmp(fixtureKmp([{ name: "extra.txt", data: Buffer.from("x") }]));
    expect(a.id).toBe(b.id);
    expect(a.version).toBe(b.version);
    expect(a.sha256).not.toBe(b.sha256);
  });

  it("does not read the keys: a sequence-driven keyboard imports, PanGloss says what it recovered", () => {
    const seq = makeZip([{ name: "sil_ipa.kmx", data: makeKmx([]) }]);
    expect(importKmp(seq)).toMatchObject({ id: "sil_ipa", version: "0", name: "sil_ipa" });
  });

  it("refuses what is not a ZIP or has no keyboard", () => {
    expect(() => importKmp(Buffer.from("not a zip at all"))).toThrow(KeyboardImportError);
    expect(() => importKmp(makeZip([{ name: "kmp.json", data: kmpJson() }]))).toThrow(
      /no compiled keyboard/,
    );
    expect(() => importKmp(fixtureKmp(), { keyboard: "nope" })).toThrow(/no keyboard nope/);
  });

  it("keeps an id and version PanGloss takes: at most 64 characters, no control character or @", () => {
    const longId = `${"k".repeat(65)}.kmx`;
    expect(() => importKmp(makeZip([{ name: longId, data: makeKmx([]) }]))).toThrow(/1 to 64/);
    expect(() => importKmp(makeZip([{ name: "a@b.kmx", data: makeKmx([]) }]))).toThrow(
      KeyboardImportError,
    );
    const v = importKmp(
      makeZip([
        { name: "k.kmx", data: makeKmx([]) },
        { name: "kmp.json", data: kmpJson(`1.0@beta${"x".repeat(80)}`) },
      ]),
    ).version;
    expect(v).toHaveLength(64);
    expect(v).not.toContain("@");
  });

  it("refuses a package whose keyboard has no name (an entry called just .kmx)", () => {
    expect(() => importKmp(makeZip([{ name: ".kmx", data: makeKmx([]) }]))).toThrow(
      KeyboardImportError,
    );
  });

  it("refuses a keyboard larger than PanGloss reads (512 KiB)", () => {
    const big = makeZip([{ name: "k.kmx", data: Buffer.alloc(KMX_MAX_BYTES + 1) }]);
    expect(() => importKmp(big)).toThrow(/512 KiB/);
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

describe("hostile archives", () => {
  const good = makeKmx([{ vk: 0x51, flags: 0x4200, out: "a" }]);
  const zipped = (kmx: Buffer) => makeZip([{ name: "k.kmx", data: kmx }]);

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

describe("KeyboardStore", () => {
  it("keeps an imported keyboard as the raw .kmx (base64) and reads it back", () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-kbd-"));
    dirs.push(dir);
    const r = importKmp(fixtureKmp());
    new KeyboardStore(dir).saveImported({
      id: r.id,
      name: r.name,
      version: r.version,
      sha256: r.sha256,
      kmx: r.kmx.toString("base64"),
    });
    const back = new KeyboardStore(dir).imported("test_az");
    expect(back).toMatchObject({
      id: "test_az",
      name: "Test AZ",
      version: "1.2",
      sha256: r.sha256,
    });
    expect(Buffer.from(back?.kmx ?? "", "base64").equals(r.kmx)).toBe(true);
    expect(new KeyboardStore(dir).imported("nope")).toBeUndefined();
  });

  it("does not take a file an earlier Vern wrote (layers, no .kmx) for an imported keyboard", () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-kbd-"));
    dirs.push(dir);
    writeFileSync(
      join(dir, "keyman-old_az.json"),
      JSON.stringify({
        id: "keyman:old_az",
        name: "Old AZ",
        version: "1.0",
        source: "keyman:old_az@1.0",
        sha256: "0".repeat(64),
        layers: { base: { D01: "a" } },
      }),
    );
    expect(new KeyboardStore(dir).imported("old_az")).toBeUndefined();
    writeFileSync(join(dir, "keyman-bad.json"), "not json");
    expect(new KeyboardStore(dir).imported("bad")).toBeUndefined();
  });
});
