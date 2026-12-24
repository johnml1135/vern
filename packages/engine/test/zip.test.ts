import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  KEYBOARD_ZIP_LIMITS,
  KeyboardImportError,
  openZip,
  openZipFile,
  type ZipLimits,
} from "../src/index.ts";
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
  it("stops a deflate bomb at the zlib layer without unbounded RSS growth", async () => {
    const bomb = makeZip([
      {
        name: "bomb.bin",
        data: Buffer.alloc(40 * 1024 * 1024),
        method: 8 as const,
        declaredSize: 1,
      },
    ]);
    const rssBefore = process.memoryUsage.rss();
    const [entry] = openZip(bomb);
    expect(() => entry?.read()).toThrow(KeyboardImportError);
    expect(process.memoryUsage.rss() - rssBefore).toBeLessThan(32 * 1024 * 1024);

    const dir = mkdtempSync(join(tmpdir(), "vern-zip-bomb-"));
    try {
      const path = join(dir, "bomb.zip");
      writeFileSync(path, bomb);
      const zip = await openZipFile(path);
      try {
        const stream = await zip.openReadStream(
          zip.entries[0] as NonNullable<(typeof zip.entries)[0]>,
        );
        await expect(
          new Promise<void>((resolve, reject) => {
            stream.on("data", () => undefined);
            stream.on("end", resolve);
            stream.on("error", reject);
          }),
        ).rejects.toThrow(KeyboardImportError);
      } finally {
        await zip.close();
      }
      expect(process.memoryUsage.rss() - rssBefore).toBeLessThan(32 * 1024 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("destroys the underlying ReadStream when the caller aborts a streaming entry", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-zip-fd-"));
    try {
      const path = join(dir, "big.zip");
      writeFileSync(
        path,
        makeZip([{ name: "big.bin", data: Buffer.alloc(8 * 1024 * 1024, 7), method: 0 }]),
      );
      const zip = await openZipFile(path);
      const fdCount = () => readdirSync("/proc/self/fd").length;
      const before = fdCount();
      try {
        for (let i = 0; i < 15; i++) {
          const stream = (await zip.openReadStream(
            zip.entries[0] as NonNullable<(typeof zip.entries)[0]>,
          )) as import("node:stream").Readable;
          await new Promise<void>((resolve) => {
            stream.once("data", () => {
              stream.destroy();
            });
            stream.once("close", resolve);
          });
        }
        // Let async close handlers settle.
        await new Promise((r) => setTimeout(r, 50));
        expect(fdCount() - before).toBeLessThanOrEqual(2);
      } finally {
        await zip.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
