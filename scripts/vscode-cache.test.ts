import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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
});
