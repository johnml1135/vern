import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ensureVSCode, vscodeCachePath } from "./vscode-cache.mjs";

describe("the shared VS Code folder", () => {
  it("is in the user's cache folder, never in the worktree", () => {
    expect(vscodeCachePath({}, "linux", "/home/u")).toBe(join("/home/u", ".cache", "vern-vscode"));
    expect(vscodeCachePath({ XDG_CACHE_HOME: "/x" }, "linux", "/home/u")).toBe(
      join("/x", "vern-vscode"),
    );
    expect(vscodeCachePath({}, "darwin", "/Users/u")).toBe(
      join("/Users/u", "Library", "Caches", "vern-vscode"),
    );
    expect(vscodeCachePath({ LOCALAPPDATA: "/l" }, "win32", "/u")).toBe(join("/l", "vern-vscode"));
    expect(vscodeCachePath({ VERN_VSCODE_CACHE: "/mine" }, "linux", "/home/u")).toBe("/mine");
  });
});

describe("ensureVSCode", () => {
  // As the library does it: remove what is there, unpack piece by piece, write the marker last.
  const fake = () => {
    const downloads: string[] = [];
    const download = async (o: { version: string; platform: string; cachePath: string }) => {
      const dir = join(o.cachePath, `vscode-${o.platform}-${o.version}`);
      if (!existsSync(join(dir, "is-complete"))) {
        downloads.push(o.version);
        mkdirSync(dir, { recursive: true });
        await new Promise((done) => setTimeout(done, 10));
        writeFileSync(join(dir, "code"), "");
        writeFileSync(join(dir, "is-complete"), "");
      }
      return join(dir, "code");
    };
    return { downloads, download };
  };
  const options = () => ({
    cache: mkdtempSync(join(tmpdir(), "vern-vscode-cache-")),
    platform: "linux-x64",
    wait: async () => {},
    ...fake(),
  });

  it("leaves one whole copy when two runs start on an empty cache, then downloads nothing", async () => {
    const o = options();
    const [a, b] = await Promise.all([ensureVSCode("1.2.3", o), ensureVSCode("1.2.3", o)]);
    expect(a).toBe(join(o.cache, "vscode-linux-x64-1.2.3", "code"));
    expect(b).toBe(a);
    expect(readdirSync(o.cache)).toEqual(["vscode-linux-x64-1.2.3"]);
    const before = o.downloads.length;
    await ensureVSCode("stable", { ...o, latest: async () => "1.2.3" });
    expect(o.downloads).toHaveLength(before);
  });

  it("replaces a half-unpacked folder", async () => {
    const o = options();
    mkdirSync(join(o.cache, "vscode-linux-x64-1.2.3"));
    expect(existsSync(await ensureVSCode("1.2.3", o))).toBe(true);
  });

  it("keeps only the two newest versions", async () => {
    const o = options();
    for (const version of ["1.9.0", "1.10.0", "1.11.0"]) await ensureVSCode(version, o);
    expect(readdirSync(o.cache).sort()).toEqual([
      "vscode-linux-x64-1.10.0",
      "vscode-linux-x64-1.11.0",
    ]);
  });

  const old = (path: string) => utimesSync(path, new Date(0), new Date(0));

  it("removes only its own old staging folders, also when nothing is downloaded", async () => {
    const o = options();
    await ensureVSCode("1.2.3", o);
    const [gone, young, foreign] = [
      "vern-vscode-staging-old",
      "vern-vscode-staging-new",
      "staging-x",
    ];
    for (const name of [gone, young, foreign]) mkdirSync(join(o.cache, name));
    old(join(o.cache, gone));
    old(join(o.cache, foreign));
    await ensureVSCode("1.2.3", o);
    expect(readdirSync(o.cache).sort()).toEqual([foreign, young, "vscode-linux-x64-1.2.3"]);
  });

  // Windows and root delete from a read-only folder, so there is nothing to fail there.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "warns, and still runs, when a folder cannot be removed",
    async () => {
      const o = options();
      const stuck = join(o.cache, "vern-vscode-staging-stuck");
      mkdirSync(join(stuck, "locked", "file"), { recursive: true });
      chmodSync(join(stuck, "locked"), 0o500);
      old(stuck);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        await expect(ensureVSCode("1.2.3", o)).resolves.toContain("1.2.3");
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(stuck));
      } finally {
        warn.mockRestore();
        chmodSync(join(stuck, "locked"), 0o700);
      }
    },
  );

  it("uses the newest copy it has when the newest release cannot be asked for", async () => {
    const o = options();
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(ensureVSCode("stable", o)).rejects.toThrow("offline");
      await ensureVSCode("1.9.0", o);
      await ensureVSCode("1.10.0", o);
      expect(await ensureVSCode("stable", o)).toContain("1.10.0");
      expect(o.downloads).toEqual(["1.9.0", "1.10.0"]);
    } finally {
      warn.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  // Retry tests.
  const release = (...versions: string[]) =>
    new Response(JSON.stringify(versions), { status: 200 });
  const notOk = () => new Response("", { status: 503 });
  const URL_PART = "update.code.visualstudio.com";

  it("asks for the newest release again after failed tries, waiting 2 s then 5 s", async () => {
    const o = options();
    const waits: number[] = [];
    o.wait = async (ms: number) => {
      waits.push(ms);
    };
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("reset"))
      .mockResolvedValueOnce(notOk())
      .mockResolvedValueOnce(release("1.2.3", "1.2.2"));
    vi.stubGlobal("fetch", fetch);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await ensureVSCode("stable", o)).toContain("1.2.3");
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(waits).toEqual([2000, 5000]);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("reset"));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("HTTP 503"));
      expect(o.downloads).toEqual(["1.2.3"]);
    } finally {
      warn.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("names the address and keeps the original error as cause when the lookup fails three times", async () => {
    const o = options();
    const original = Object.assign(new Error(""), { code: "ENOTFOUND" });
    const fetch = vi.fn(async () => {
      throw original;
    });
    vi.stubGlobal("fetch", fetch);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const error = await ensureVSCode("stable", o).catch((e: unknown) => e as Error);
      expect(error.message).toContain(URL_PART);
      expect(error.message).toContain("3 times");
      expect(error.cause).toBe(original);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(warn).toHaveBeenCalledTimes(3);
      // An empty message gives way to the code.
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("ENOTFOUND"));
      expect(o.downloads).toEqual([]);
    } finally {
      warn.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("names the version, and starts each try with an empty staging folder, when a download fails three times", async () => {
    const o = options();
    const seen: string[][] = [];
    o.download = async (x: { version: string; platform: string; cachePath: string }) => {
      seen.push(readdirSync(x.cachePath));
      writeFileSync(join(x.cachePath, "partial"), "");
      throw new Error("socket hang up");
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const error = await ensureVSCode("1.2.3", o).catch((e: unknown) => e as Error);
      expect(error.message).toContain("download of VS Code 1.2.3");
      expect(error.message).toContain("3 times");
      expect(error.cause).toEqual(new Error("socket hang up"));
      expect(seen).toEqual([[], [], []]);
      expect(warn).toHaveBeenCalledTimes(3);
      expect(readdirSync(o.cache).filter((n) => n.startsWith("vern-vscode-staging-"))).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("uses the local copy when the lookup fails three times", async () => {
    const o = options();
    await ensureVSCode("1.9.0", o);
    const fetch = vi.fn(async () => {
      throw new Error("offline");
    });
    vi.stubGlobal("fetch", fetch);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await ensureVSCode("stable", o)).toContain("1.9.0");
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("using 1.9.0"));
    } finally {
      warn.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
