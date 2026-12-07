import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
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
  const h = await openProject(fwdata, { cacheDir: cache });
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
