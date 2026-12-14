import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import { openProject } from "../src/index.ts";
import { makeProject } from "./helpers.ts";

const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

test("openProject copies the project and store, and leaves the source untouched", async () => {
  const { fwdata, dir, cache } = makeProject();
  const before = { sha: sha(fwdata), mtime: statSync(fwdata).mtimeMs, size: statSync(fwdata).size };
  const h = await openProject(fwdata, { cacheDir: cache });

  expect(h.cachedPath.startsWith(cache)).toBe(true);
  expect(sha(h.cachedPath)).toBe(before.sha);
  expect(existsSync(join(h.cachedPath, "..", "WritingSystemStore", "xx.ldml"))).toBe(true);
  expect(h.sourceMtimeMs).toBe(before.mtime);
  expect(await h.isStale()).toBe(false);

  const after = statSync(fwdata);
  expect({ sha: sha(fwdata), mtime: after.mtimeMs, size: after.size }).toEqual(before);
  expect(existsSync(join(dir, "Demo.fwdata.lock"))).toBe(false);
});

test("a second open with the same mtime reuses the copy", async () => {
  const { fwdata, cache } = makeProject();
  const a = await openProject(fwdata, { cacheDir: cache });
  const b = await openProject(fwdata, { cacheDir: cache });
  expect(b.cachedPath).toBe(a.cachedPath);
});

test("refresh copies again when the source mtime changes and drops the old copy", async () => {
  const { fwdata, cache } = makeProject();
  const h = await openProject(fwdata, { cacheDir: cache, pruneGraceMs: 0 });
  const first = h.cachedPath;
  expect(await h.refresh()).toBe(false);

  writeFileSync(fwdata, `${readFileSync(fwdata, "utf8")}<!-- saved -->\n`);
  utimesSync(fwdata, new Date(), new Date(Date.now() + 5000));
  expect(await h.isStale()).toBe(true);
  expect(await h.refresh()).toBe(true);
  expect(h.cachedPath).not.toBe(first);
  expect(readFileSync(h.cachedPath, "utf8")).toContain("<!-- saved -->");
  expect(existsSync(first)).toBe(false);
  expect(await h.isStale()).toBe(false);
});

test("a project without a WritingSystemStore still opens", async () => {
  const { fwdata, dir, cache } = makeProject();
  const { rmSync } = await import("node:fs");
  rmSync(join(dir, "WritingSystemStore"), { recursive: true });
  const h = await openProject(fwdata, { cacheDir: cache });
  expect(existsSync(h.cachedPath)).toBe(true);
});

test("two windows opening the same project at the same mtime both succeed and share one copy", async () => {
  const { fwdata, cache } = makeProject();
  const hs = await Promise.all([1, 2, 3, 4].map(() => openProject(fwdata, { cacheDir: cache })));
  expect(new Set(hs.map((h) => h.cachedPath)).size).toBe(1);
  expect(readdirSync(cache).filter((n) => n.includes(".tmp-"))).toEqual([]);
  expect(existsSync(hs[0]?.cachedPath ?? "")).toBe(true);
});

test("a newer copy does not prune an older one that is still within the grace period", async () => {
  const { fwdata, cache } = makeProject();
  const h = await openProject(fwdata, { cacheDir: cache });
  const first = h.cachedPath;
  writeFileSync(fwdata, `${readFileSync(fwdata, "utf8")}<!-- saved -->\n`);
  utimesSync(fwdata, new Date(), new Date(Date.now() + 5000));
  await h.refresh();
  expect(existsSync(first)).toBe(true);
});

test("a leftover temp dir older than the grace is removed, a young one is kept", async () => {
  const { fwdata, cache } = makeProject();
  const h = await openProject(fwdata, { cacheDir: cache });
  const key = basename(dirname(h.cachedPath)).split("-")[0];
  const old = join(cache, `${key}-1.tmp-1-dead`);
  const young = join(cache, `${key}-2.tmp-2-live`);
  mkdirSync(old);
  mkdirSync(young);
  const past = new Date(Date.now() - 3_600_000);
  utimesSync(old, past, past);
  await h.refresh({ fresh: true });
  expect(existsSync(old)).toBe(false);
  expect(existsSync(young)).toBe(true);
});

test("a source that changes during the copy is recopied, and gives up with an error if it never settles", async () => {
  const { fwdata, cache } = makeProject();
  let bump = 0;
  const realCp = (await import("node:fs/promises")).cp;
  vi.resetModules();
  vi.doMock("node:fs/promises", async (orig) => {
    const m = await orig<typeof import("node:fs/promises")>();
    return {
      ...m,
      cp: async (...args: Parameters<typeof m.cp>) => {
        await realCp(...args);
        if (String(args[0]) === fwdata) {
          writeFileSync(fwdata, `${readFileSync(fwdata, "utf8")}<!-- ${++bump} -->\n`);
          utimesSync(fwdata, new Date(), new Date(Date.now() + bump * 1000));
        }
      },
    };
  });
  const { openProject: open } = await import("../src/cache.ts");
  await expect(open(fwdata, { cacheDir: cache })).rejects.toThrow(/kept changing/);
  expect(bump).toBe(3);
  expect(readdirSync(cache)).toEqual([]);
  vi.doUnmock("node:fs/promises");
  vi.resetModules();
});

test("pruning ignores a copy that vanished but records any other error without failing the open", async () => {
  const { fwdata, cache } = makeProject();
  const key = createHash("sha256").update(fwdata).digest("hex").slice(0, 16);
  const stale = join(cache, `${key}-1`);
  mkdirSync(stale, { recursive: true });
  const denied = (path: string, code: string) => {
    vi.resetModules();
    vi.doMock("node:fs/promises", async (orig) => {
      const m = await orig<typeof import("node:fs/promises")>();
      return {
        ...m,
        stat: async (...args: Parameters<typeof m.stat>) => {
          if (String(args[0]) === path) throw Object.assign(new Error(code), { code });
          return m.stat(...args);
        },
      };
    });
    return import("../src/cache.ts");
  };
  const gone = await denied(stale, "ENOENT");
  expect((await gone.openProject(fwdata, { cacheDir: cache })).problems).toEqual([]);
  const eacces = await denied(stale, "EACCES");
  const h = await eacces.openProject(fwdata, { cacheDir: cache });
  expect(h.cachedPath).toBeTruthy();
  expect(h.problems).toEqual([expect.stringContaining(`Could not prune ${stale}: EACCES`)]);
  vi.doUnmock("node:fs/promises");
  vi.resetModules();
});

const touch = (path: string, secondsAhead = 5) =>
  utimesSync(path, new Date(), new Date(Date.now() + secondsAhead * 1000));

test("a changed writing-system file alone makes the copy stale, and refresh copies the new store (#327)", async () => {
  const { fwdata, dir, cache } = makeProject();
  const h = await openProject(fwdata, { cacheDir: cache });
  const first = h.cachedPath;
  const ldml = join(dir, "WritingSystemStore", "xx.ldml");
  writeFileSync(ldml, `${readFileSync(ldml, "utf8")}<!-- direction changed -->\n`);
  touch(ldml);
  expect(await h.isStale()).toBe(true);
  expect(await h.refresh()).toBe(true);
  expect(h.cachedPath).not.toBe(first);
  expect(readFileSync(join(h.cachedPath, "..", "WritingSystemStore", "xx.ldml"), "utf8")).toContain(
    "direction changed",
  );
  expect(await h.isStale()).toBe(false);
});

test("a fresh refresh makes a new copy at a new path even when nothing changed (#327)", async () => {
  const { fwdata, cache } = makeProject();
  const h = await openProject(fwdata, { cacheDir: cache });
  const first = h.cachedPath;
  expect(await h.refresh({ fresh: true })).toBe(true);
  expect(h.cachedPath).not.toBe(first);
  expect(sha(h.cachedPath)).toBe(sha(first));
  expect(await h.isStale()).toBe(false);
});

test("settled is true for files that stay put and false for a project still being written (#327)", async () => {
  const { fwdata, cache } = makeProject();
  const h = await openProject(fwdata, { cacheDir: cache });
  expect(await h.settled(30)).toBe(true);
  const writing = h.settled(80);
  await new Promise((r) => setTimeout(r, 20));
  writeFileSync(fwdata, `${readFileSync(fwdata, "utf8")}<!-- still writing -->\n`);
  expect(await writing).toBe(false);
});
