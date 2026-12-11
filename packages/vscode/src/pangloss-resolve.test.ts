import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cachePath,
  detectLibc,
  downloadUrl,
  inspectPangloss,
  type Pin,
  parsePin,
  platformKey,
  resolvePangloss,
  sha256File,
} from "./pangloss-resolve.ts";

let chmodFailsIn = "";
// ESM exports cannot be spied on, so wrap chmod once and switch it per test.
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  return {
    ...real,
    chmod: (...a: Parameters<typeof real.chmod>) =>
      chmodFailsIn && String(a[0]).startsWith(chmodFailsIn)
        ? Promise.reject(new Error("EPERM"))
        : real.chmod(...a),
  };
});

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "../test/fixtures/fake-binary.txt");
const FIXTURE_SHA = "da2c445aaa3275184b708fe9d651d463f17ef3704880c1a11b713a952a0ce502";
const realPin = parsePin(readFileSync(join(here, "../../../pangloss.pin.json"), "utf8"));

const pin: Pin = {
  ...realPin,
  tag: "v9.9.9",
  assets: { "linux-x64": { name: "fake-binary.txt", sha256: FIXTURE_SHA, size: 27 } },
};
const store = () => mkdtempSync(join(tmpdir(), "vern-store-"));
const target = (dir: string) => join(dir, "pangloss", "v9.9.9", "fake-binary.txt");
const base = { pin, platform: "linux", arch: "x64" };

// A local HTTP server stands in for GitHub. `fetch` is injected to point release URLs at it.
let server: Server;
let origin: string;
let hits: string[] = [];
// Takes over a request, to stall or stream forever.
let custom: ((res: ServerResponse) => void) | undefined;
let serve: (url: string) => { status: number; body?: Buffer | string } = () => ({ status: 404 });
beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push(req.url ?? "");
    if (custom) return custom(res);
    const r = serve(req.url ?? "");
    res.statusCode = r.status;
    res.end(r.body);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));
const toLocal: typeof fetch = (input, init) =>
  fetch(String(input).replace("https://github.com", origin), init);
const RELEASE_PATH = "/sillsdev/PanGloss/releases/download/v9.9.9/fake-binary.txt";

describe("pin file", () => {
  it("parses the committed pin", () => {
    expect(realPin.tag).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(realPin.assets["linux-x64"]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(realPin.assets["win32-x64"]?.name).toBe("pangloss-win-x64.exe");
  });
  it("builds the release URL and cache path", () => {
    const a = realPin.assets["linux-x64"];
    if (!a) throw new Error("no asset");
    expect(downloadUrl(realPin, a)).toBe(
      `https://github.com/sillsdev/PanGloss/releases/download/${realPin.tag}/pangloss-linux-x64`,
    );
    expect(cachePath("/store", realPin, a)).toBe(
      `/store/pangloss/${realPin.tag}/pangloss-linux-x64`,
    );
  });
  it("maps platforms", () => {
    expect(platformKey("linux", "x64")).toBe("linux-x64");
    expect(platformKey("win32", "x64")).toBe("win32-x64");
    expect(platformKey("win32", "arm64")).toBe("win32-arm64");
    expect(platformKey("linux", "arm64")).toBe("linux-arm64");
    expect(platformKey("linux", "arm")).toBe("linux-armhf");
    expect(platformKey("darwin", "arm64")).toBe("darwin-arm64");
    expect(platformKey("darwin", "x64")).toBe("darwin-x64");
    expect(platformKey("win32", "ia32")).toBeUndefined();
    expect(platformKey("darwin", "arm")).toBeUndefined();
    expect(platformKey("linux", "ia32")).toBeUndefined();
    expect(platformKey("freebsd", "x64")).toBeUndefined();
  });
  it("maps musl Linux to the alpine targets", () => {
    expect(platformKey("linux", "x64", "musl")).toBe("alpine-x64");
    expect(platformKey("linux", "arm64", "musl")).toBe("alpine-arm64");
    expect(platformKey("linux", "x64", "glibc")).toBe("linux-x64");
    // no musl 32-bit ARM build is published
    expect(platformKey("linux", "arm", "musl")).toBeUndefined();
    // libc means nothing off Linux
    expect(platformKey("darwin", "arm64", "musl")).toBe("darwin-arm64");
    expect(platformKey("win32", "x64", "musl")).toBe("win32-x64");
  });
  it("detects musl from the diagnostic report, then from Alpine's marker file", () => {
    const never = () => {
      throw new Error("marker must not be consulted");
    };
    expect(detectLibc(() => ({ header: { glibcVersionRuntime: "2.39" } }), never)).toBe("glibc");
    expect(detectLibc(() => ({ header: {} }), never)).toBe("musl");
    expect(
      detectLibc(
        () => undefined,
        () => true,
      ),
    ).toBe("musl");
    expect(
      detectLibc(
        () => undefined,
        () => false,
      ),
    ).toBe("glibc");
    const broken = () => {
      throw new Error("report unavailable");
    };
    expect(detectLibc(broken, () => true)).toBe("musl");
    expect(detectLibc(broken, () => false)).toBe("glibc");
  });
  it("pins every platform the vsix targets", () => {
    const targets = [
      "win32-x64",
      "win32-arm64",
      "linux-x64",
      "linux-arm64",
      "linux-armhf",
      "alpine-x64",
      "alpine-arm64",
      "darwin-x64",
      "darwin-arm64",
    ];
    expect(Object.keys(realPin.assets).sort()).toEqual([...targets].sort());
    for (const k of targets) {
      expect(realPin.assets[k]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
  it("downloads the alpine asset on musl and the glibc one otherwise", async () => {
    const two: Pin = {
      ...pin,
      assets: {
        "linux-x64": { name: "g.bin", sha256: "a".repeat(64), size: 1 },
        "alpine-x64": { name: "m.bin", sha256: "b".repeat(64), size: 1 },
      },
    };
    const input = { pin: two, platform: "linux", arch: "x64", storageDir: store() };
    expect(await inspectPangloss({ ...input, libc: "musl" })).toMatchObject({
      kind: "needs-download",
      asset: { name: "m.bin" },
    });
    expect(await inspectPangloss(input)).toMatchObject({
      kind: "needs-download",
      asset: { name: "g.bin" },
    });
  });
});

describe("resolvePangloss", () => {
  it("prefers the override and does no I/O", async () => {
    const r = await resolvePangloss({ ...base, storageDir: "/none", override: "/my/pangloss" });
    expect(r).toEqual({ kind: "ready", path: "/my/pangloss", source: "override" });
  });

  it("uses a bundled binary that matches the pin, with no network", async () => {
    hits = [];
    const bundled = store();
    copyFileSync(fixture, join(bundled, "fake-binary.txt"));
    const r = await resolvePangloss({
      ...base,
      storageDir: "/none",
      bundledDir: bundled,
      fetch: toLocal,
    });
    expect(r).toEqual({ kind: "ready", path: join(bundled, "fake-binary.txt"), source: "bundled" });
    expect(hits).toEqual([]);
  });

  it("ignores a bundled binary whose hash differs and downloads instead", async () => {
    serve = (url) =>
      url === RELEASE_PATH ? { status: 200, body: readFileSync(fixture) } : { status: 404 };
    const bundled = store();
    writeFileSync(join(bundled, "fake-binary.txt"), "tampered");
    const r = await resolvePangloss({
      ...base,
      storageDir: store(),
      bundledDir: bundled,
      fetch: toLocal,
    });
    expect(r).toMatchObject({ kind: "ready", source: "downloaded" });
  });

  it("downloads instead when the bundled binary cannot be made executable", async () => {
    serve = (url) =>
      url === RELEASE_PATH ? { status: 200, body: readFileSync(fixture) } : { status: 404 };
    const bundled = store();
    const file = join(bundled, "fake-binary.txt");
    copyFileSync(fixture, file);
    chmodFailsIn = bundled;
    try {
      const r = await resolvePangloss({
        ...base,
        storageDir: store(),
        bundledDir: bundled,
        fetch: toLocal,
      });
      expect(r).toMatchObject({ kind: "ready", source: "downloaded" });
    } finally {
      chmodFailsIn = "";
    }
  });

  it("downloads, verifies, makes executable and caches", async () => {
    hits = [];
    serve = (url) =>
      url === RELEASE_PATH ? { status: 200, body: readFileSync(fixture) } : { status: 404 };
    const dir = store();
    const progress: number[] = [];
    const r = await resolvePangloss({
      ...base,
      storageDir: dir,
      fetch: toLocal,
      onProgress: (n) => progress.push(n),
    });
    expect(r).toEqual({ kind: "ready", path: target(dir), source: "downloaded" });
    expect(await sha256File(target(dir))).toBe(FIXTURE_SHA);
    expect(statSync(target(dir)).mode & 0o111).not.toBe(0);
    expect(progress.at(-1)).toBe(27);
    // No temp files left behind.
    expect(readdirSync(dirname(target(dir)))).toEqual(["fake-binary.txt"]);

    // The second call reuses the cache.
    hits = [];
    const again = await resolvePangloss({ ...base, storageDir: dir, fetch: toLocal });
    expect(again).toMatchObject({ kind: "ready", source: "cached" });
    expect(hits).toEqual([]);
  });

  it("refuses a download with the wrong hash and leaves nothing on disk", async () => {
    serve = () => ({ status: 200, body: "not the pinned binary" });
    const dir = store();
    const r = await resolvePangloss({ ...base, storageDir: dir, fetch: toLocal });
    expect(r).toMatchObject({ kind: "failed", reason: "hash-mismatch" });
    expect(existsSync(target(dir))).toBe(false);
    expect(readdirSync(dirname(target(dir)))).toEqual([]);
  });

  it("gives up on a server that never answers", async () => {
    custom = () => {}; // accepts the request and says nothing
    try {
      const dir = store();
      const r = await resolvePangloss({
        ...base,
        storageDir: dir,
        fetch: toLocal,
        connectTimeoutMs: 150,
      });
      expect(r).toMatchObject({ kind: "failed", reason: "download" });
      expect(existsSync(target(dir))).toBe(false);
    } finally {
      custom = undefined;
    }
  });

  it("gives up on a body that stalls part way", async () => {
    custom = (res) => {
      res.writeHead(200, { "content-length": "27" });
      res.write("abc"); // then nothing
    };
    try {
      const dir = store();
      const r = await resolvePangloss({
        ...base,
        storageDir: dir,
        fetch: toLocal,
        idleTimeoutMs: 150,
      });
      expect(r).toMatchObject({ kind: "failed", reason: "download" });
      expect(readdirSync(dirname(target(dir)))).toEqual([]);
    } finally {
      custom = undefined;
    }
  });

  it("stops a body longer than the pinned size", async () => {
    let sent = 0;
    custom = (res) => {
      res.writeHead(200);
      const t = setInterval(() => {
        sent += 1000;
        if (!res.write(Buffer.alloc(1000))) return;
      }, 5);
      res.on("close", () => clearInterval(t));
    };
    try {
      const dir = store();
      const r = await resolvePangloss({ ...base, storageDir: dir, fetch: toLocal });
      expect(r).toMatchObject({ kind: "failed", reason: "download" });
      expect(sent).toBeLessThan(100_000);
      expect(readdirSync(dirname(target(dir)))).toEqual([]);
    } finally {
      custom = undefined;
    }
  });

  it("honours an abort signal", async () => {
    custom = () => {};
    try {
      const ctl = new AbortController();
      setTimeout(() => ctl.abort(new Error("cancelled")), 100);
      const r = await resolvePangloss({
        ...base,
        storageDir: store(),
        fetch: toLocal,
        signal: ctl.signal,
      });
      expect(r).toMatchObject({ kind: "failed", reason: "download" });
    } finally {
      custom = undefined;
    }
  });

  it("reports an HTTP error", async () => {
    serve = () => ({ status: 404 });
    const r = await resolvePangloss({ ...base, storageDir: store(), fetch: toLocal });
    expect(r).toMatchObject({
      kind: "failed",
      reason: "download",
      message: expect.stringContaining("404"),
    });
  });

  it("reports an unreachable network", async () => {
    const r = await resolvePangloss({
      ...base,
      storageDir: store(),
      fetch: () => Promise.reject(new Error("getaddrinfo ENOTFOUND github.com")),
    });
    expect(r).toMatchObject({
      kind: "failed",
      reason: "download",
      message: expect.stringContaining("ENOTFOUND"),
    });
  });

  it("replaces a cached file whose hash is wrong", async () => {
    serve = () => ({ status: 200, body: readFileSync(fixture) });
    const dir = store();
    mkdirSync(dirname(target(dir)), { recursive: true });
    writeFileSync(target(dir), "truncat");
    const r = await resolvePangloss({ ...base, storageDir: dir, fetch: toLocal });
    expect(r).toMatchObject({ kind: "ready", source: "downloaded" });
    expect(await sha256File(target(dir))).toBe(FIXTURE_SHA);
  });

  it("says plainly that a platform is unsupported", async () => {
    const r = await resolvePangloss({
      ...base,
      platform: "darwin",
      arch: "arm64",
      storageDir: "/s",
    });
    expect(r).toMatchObject({
      kind: "unsupported",
      message: expect.stringContaining("darwin-arm64"),
    });
  });
});
