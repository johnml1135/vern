import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  cachePath,
  downloadUrl,
  type Pin,
  parsePin,
  platformKey,
  resolvePangloss,
  sha256File,
} from "./pangloss-resolve.ts";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "../test/fixtures/fake-binary.txt");
const FIXTURE_SHA = "da2c445aaa3275184b708fe9d651d463f17ef3704880c1a11b713a952a0ce502";
const realPin = parsePin(readFileSync(join(here, "../../../pangloss.pin.json"), "utf8"));

const pin: Pin = {
  ...realPin,
  assets: { "linux-x64": { name: "fake-binary.txt", sha256: FIXTURE_SHA, size: 27 } },
};
const base = { pin, platform: "linux", arch: "x64", exists: existsSync };

describe("pin file", () => {
  it("parses the committed pin", () => {
    expect(realPin.tag).toBe("v0.39.17");
    expect(realPin.assets["linux-x64"]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(realPin.assets["win32-x64"]?.name).toBe("pangloss-win-x64.exe");
  });
  it("builds the release URL and cache path", () => {
    const a = realPin.assets["linux-x64"];
    if (!a) throw new Error("no asset");
    expect(downloadUrl(realPin, a)).toBe(
      "https://github.com/sillsdev/PanGloss/releases/download/v0.39.17/pangloss-linux-x64",
    );
    expect(cachePath("/store", realPin, a)).toBe("/store/pangloss/v0.39.17/pangloss-linux-x64");
  });
  it("maps platforms", () => {
    expect(platformKey("linux", "x64")).toBe("linux-x64");
    expect(platformKey("win32", "x64")).toBe("win32-x64");
    expect(platformKey("darwin", "arm64")).toBeUndefined();
  });
});

describe("resolvePangloss", () => {
  it("prefers the override and skips every check", async () => {
    const r = await resolvePangloss({ ...base, storageDir: "/none", override: "/my/pangloss" });
    expect(r).toEqual({ kind: "override", path: "/my/pangloss" });
  });

  it("asks for a download when the cache is empty", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-store-"));
    const r = await resolvePangloss({ ...base, storageDir: dir });
    expect(r).toMatchObject({
      kind: "needs-download",
      path: join(dir, "pangloss", "v0.39.17", "fake-binary.txt"),
    });
  });

  it("accepts a cached file whose sha256 matches", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-store-"));
    mkdirSync(join(dir, "pangloss", "v0.39.17"), { recursive: true });
    copyFileSync(fixture, join(dir, "pangloss", "v0.39.17", "fake-binary.txt"));
    expect(await sha256File(fixture)).toBe(FIXTURE_SHA);
    const r = await resolvePangloss({ ...base, storageDir: dir });
    expect(r.kind).toBe("cached");
  });

  it("flags a cached file with the wrong hash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-store-"));
    mkdirSync(join(dir, "pangloss", "v0.39.17"), { recursive: true });
    copyFileSync(fixture, join(dir, "pangloss", "v0.39.17", "fake-binary.txt"));
    const wrong: Pin = {
      ...pin,
      assets: { "linux-x64": { name: "fake-binary.txt", sha256: "0".repeat(64), size: 27 } },
    };
    const r = await resolvePangloss({ ...base, pin: wrong, storageDir: dir });
    expect(r).toMatchObject({ kind: "corrupt", expected: "0".repeat(64), actual: FIXTURE_SHA });
  });

  it("reports an unsupported platform", async () => {
    const r = await resolvePangloss({
      ...base,
      platform: "darwin",
      arch: "arm64",
      storageDir: "/s",
    });
    expect(r.kind).toBe("unsupported");
  });
});
