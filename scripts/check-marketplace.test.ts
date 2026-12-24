import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const checker = join(import.meta.dirname, "check-marketplace.mjs");

type RouteResult = [status: number, body: string];
type Routes = (base: string) => Record<string, RouteResult>;

/** Runs the checker once (timeout 0) against a local server with a two-platform pangloss.pin.json. */
async function check(args: string[], routes: Routes) {
  const dir = mkdtempSync(join(tmpdir(), "vern-check-marketplace-"));
  writeFileSync(
    join(dir, "pangloss.pin.json"),
    JSON.stringify({ assets: { "linux-x64": {}, "win32-x64": {} } }),
  );
  const server = createServer((req, res) => {
    const port = (server.address() as AddressInfo).port;
    const [status, body] = routes(`http://127.0.0.1:${port}`)[req.url ?? ""] ?? [404, ""];
    res.writeHead(status).end(body);
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = { ...process.env, MARKETPLACE_BASE: base, OPEN_VSX_BASE: base };
  try {
    return await new Promise<{ code: number; out: string }>((done) =>
      execFile(process.execPath, [checker, ...args], { cwd: dir, env }, (error, stdout, stderr) =>
        done({ code: typeof error?.code === "number" ? error.code : 0, out: stdout + stderr }),
      ),
    );
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const meta = (
  base: string,
  version: string,
  targetPlatform: string,
  downloadPath?: string,
): RouteResult => [
  200,
  JSON.stringify({
    version,
    targetPlatform,
    files: downloadPath ? { download: `${base}${downloadPath}` } : {},
  }),
];

const mpPath = (version: string, platform: string) =>
  `/_apis/public/gallery/publishers/johnml1135/vsextensions/vern/${version}/vspackage?targetPlatform=${platform}`;

describe("scripts/check-marketplace.mjs", () => {
  it("marketplace (default) passes when all platforms return 200", async () => {
    const r = await check(["0.9.0", "0", "0"], () => ({
      [mpPath("0.9.0", "linux-x64")]: [200, "x"],
      [mpPath("0.9.0", "win32-x64")]: [200, "x"],
    }));
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("all 2 platforms of vern 0.9.0 are downloadable from the Marketplace");
  });

  it("marketplace fails naming only missing platforms", async () => {
    const r = await check(["0.9.0", "0", "0"], () => ({
      [mpPath("0.9.0", "linux-x64")]: [200, "x"],
    }));
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain("not downloadable from the Marketplace for: win32-x64.");
    expect(r.out).not.toContain("for: linux-x64");
    expect(r.out).toContain("target=marketplace");
  });

  it("open-vsx passes when all platforms return matching metadata and downloadable files", async () => {
    const r = await check(["0.9.0", "0", "0", "open-vsx"], (base) => ({
      "/api/johnml1135/vern/linux-x64/0.9.0": meta(base, "0.9.0", "linux-x64", "/linux.vsix"),
      "/linux.vsix": [200, "x"],
      "/api/johnml1135/vern/win32-x64/0.9.0": meta(base, "0.9.0", "win32-x64", "/win.vsix"),
      "/win.vsix": [200, "x"],
    }));
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("all 2 platforms of vern 0.9.0 are downloadable from Open VSX");
  });

  it("open-vsx fails naming only the missing platform on 404, mismatch, or broken download", async () => {
    const cases: Array<[string, Routes]> = [
      [
        "metadata 404",
        (base) => ({
          "/api/johnml1135/vern/linux-x64/0.9.0": meta(base, "0.9.0", "linux-x64", "/linux.vsix"),
          "/linux.vsix": [200, "x"],
        }),
      ],
      [
        "targetPlatform mismatch",
        (base) => ({
          "/api/johnml1135/vern/linux-x64/0.9.0": meta(base, "0.9.0", "linux-x64", "/linux.vsix"),
          "/linux.vsix": [200, "x"],
          "/api/johnml1135/vern/win32-x64/0.9.0": meta(base, "0.9.0", "darwin-x64", "/win.vsix"),
          "/win.vsix": [200, "x"],
        }),
      ],
      [
        "version mismatch",
        (base) => ({
          "/api/johnml1135/vern/linux-x64/0.9.0": meta(base, "0.9.0", "linux-x64", "/linux.vsix"),
          "/linux.vsix": [200, "x"],
          "/api/johnml1135/vern/win32-x64/0.9.0": meta(base, "0.8.9", "win32-x64", "/win.vsix"),
          "/win.vsix": [200, "x"],
        }),
      ],
      [
        "missing files.download",
        (base) => ({
          "/api/johnml1135/vern/linux-x64/0.9.0": meta(base, "0.9.0", "linux-x64", "/linux.vsix"),
          "/linux.vsix": [200, "x"],
          "/api/johnml1135/vern/win32-x64/0.9.0": meta(base, "0.9.0", "win32-x64"),
        }),
      ],
      [
        "download 404",
        (base) => ({
          "/api/johnml1135/vern/linux-x64/0.9.0": meta(base, "0.9.0", "linux-x64", "/linux.vsix"),
          "/linux.vsix": [200, "x"],
          "/api/johnml1135/vern/win32-x64/0.9.0": meta(base, "0.9.0", "win32-x64", "/win.vsix"),
        }),
      ],
    ];
    for (const [label, routes] of cases) {
      const r = await check(["0.9.0", "0", "0", "open-vsx"], routes);
      expect(r.code, `${label}: ${r.out}`).toBe(1);
      expect(r.out, label).toContain("not downloadable from Open VSX for: win32-x64.");
      expect(r.out, label).not.toContain("for: linux-x64");
      expect(r.out, label).toContain("target=open-vsx");
    }
  });

  it("exits 2 on invalid target or missing version", async () => {
    const badTarget = await check(["0.9.0", "0", "0", "npm"], () => ({}));
    expect(badTarget.code, badTarget.out).toBe(2);
    expect(badTarget.out).toContain("usage:");
    const noVersion = await check([], () => ({}));
    expect(noVersion.code, noVersion.out).toBe(2);
    expect(noVersion.out).toContain("usage:");
  });
});
