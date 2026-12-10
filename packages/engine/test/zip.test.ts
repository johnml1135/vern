import { describe, expect, it } from "vitest";
import { KEYBOARD_ZIP_LIMITS, KeyboardImportError, openZip, type ZipLimits } from "../src/index.ts";
import { makeZip } from "./keyboard/make-kmp.ts";

const f = (name: string, data = "x", extra = {}) => ({
  name,
  data: Buffer.from(data),
  method: 0 as const,
  ...extra,
});
const small: ZipLimits = {
  maxEntries: 3,
  maxEntryBytes: 100,
  maxTotalBytes: 150,
  maxArchiveBytes: 100_000,
};

describe("openZip limits", () => {
  it("keeps the keyboard defaults and reads entries", () => {
    expect(KEYBOARD_ZIP_LIMITS.maxEntryBytes).toBe(8 * 1024 * 1024);
    const [a] = openZip(makeZip([f("a/b.txt", "hello")]));
    expect(a?.read().toString()).toBe("hello");
    expect(a?.symlink).toBe(false);
  });
  it("takes the limits as a parameter", () => {
    const big = makeZip([f("a", "y".repeat(101))]);
    expect(() => openZip(big, small)).toThrow(/larger than 100/);
    expect(openZip(big, { ...small, maxEntryBytes: 200 })).toHaveLength(1);
    // Over the default 8 MB entry limit but inside a sample-sized one.
    const huge = makeZip([f("a", "z", { declaredSize: 20 * 1024 * 1024 })]);
    expect(() => openZip(huge)).toThrow(/larger than/);
    expect(openZip(huge, { ...KEYBOARD_ZIP_LIMITS, maxEntryBytes: 64 * 1024 * 1024 })).toHaveLength(
      1,
    );
  });
  it("refuses an oversize declared size before inflating (at open, not at read)", () => {
    const z = makeZip([f("a", "z", { declaredSize: 4 * 1024 * 1024 * 1024 - 2 })]);
    expect(() => openZip(z, small)).toThrow(KeyboardImportError);
  });
  it("refuses the total of declared sizes and too many entries", () => {
    expect(() => openZip(makeZip([f("a", "1".repeat(90)), f("b", "2".repeat(90))]), small)).toThrow(
      /too much data/,
    );
    expect(() => openZip(makeZip(["a", "b", "c", "d"].map((n) => f(n))), small)).toThrow(/entries/);
  });
  it("refuses an archive over the archive limit", () => {
    expect(() =>
      openZip(makeZip([f("a", "1".repeat(50))]), { ...small, maxArchiveBytes: 60 }),
    ).toThrow(/too large/);
  });
  it("refuses duplicate names and names that differ only in case", () => {
    expect(() => openZip(makeZip([f("tam/LICENSE"), f("tam/LICENSE")]))).toThrow(/duplicate/);
    expect(() => openZip(makeZip([f("tam/LICENSE"), f("tam/license")]))).toThrow(/only in case/);
  });
  it("marks symbolic links", () => {
    const [a, b] = openZip(makeZip([f("a", "t", { symlink: true }), f("b")]));
    expect([a?.symlink, b?.symlink]).toEqual([true, false]);
  });
});
