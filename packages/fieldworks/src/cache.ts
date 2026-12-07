import { createHash } from "node:crypto";
import { cp, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export interface OpenProjectOptions {
  /** Directory the extension owns (globalStorage). Copies live under it. */
  cacheDir: string;
}

export interface ProjectHandle {
  /** The original, never written. */
  readonly sourcePath: string;
  /** The copy to read; its WritingSystemStore sits next to it. */
  readonly cachedPath: string;
  /** mtime of the source when the copy was made. */
  readonly sourceMtimeMs: number;
  /** True when the source's mtime differs from the copy's. */
  isStale(): Promise<boolean>;
  /** Re-copies when the source changed. Returns true when the cached path changed. */
  refresh(): Promise<boolean>;
}

const STORE = "WritingSystemStore";

/**
 * Copies the .fwdata and its WritingSystemStore into the cache (L17), keyed by path and mtime, so
 * vern never holds a lock on the project. The source is only ever read.
 */
export async function openProject(
  fwdataPath: string,
  opts: OpenProjectOptions,
): Promise<ProjectHandle> {
  let sourceMtimeMs = 0;
  let cachedPath = "";

  async function copyIfNeeded(): Promise<void> {
    const st = await stat(fwdataPath);
    const key = createHash("sha256").update(fwdataPath).digest("hex").slice(0, 16);
    const dir = join(opts.cacheDir, `${key}-${Math.round(st.mtimeMs)}`);
    const target = join(dir, basename(fwdataPath));
    try {
      await stat(target);
    } catch {
      const tmp = `${dir}.tmp-${process.pid}`;
      await rm(tmp, { recursive: true, force: true });
      await mkdir(tmp, { recursive: true });
      await cp(fwdataPath, join(tmp, basename(fwdataPath)));
      try {
        await cp(join(dirname(fwdataPath), STORE), join(tmp, STORE), { recursive: true });
      } catch (e) {
        // A project without a store is fine; ws() falls back to the repository.
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      await rename(tmp, dir);
    }
    sourceMtimeMs = st.mtimeMs;
    cachedPath = target;
    await pruneOld(opts.cacheDir, key, dir);
  }

  await copyIfNeeded();

  return {
    sourcePath: fwdataPath,
    get cachedPath() {
      return cachedPath;
    },
    get sourceMtimeMs() {
      return sourceMtimeMs;
    },
    async isStale() {
      return (await stat(fwdataPath)).mtimeMs !== sourceMtimeMs;
    },
    async refresh() {
      const before = cachedPath;
      await copyIfNeeded();
      return cachedPath !== before;
    },
  };
}

/** Drops older copies of the same project; other projects' copies stay. */
async function pruneOld(cacheDir: string, key: string, keep: string): Promise<void> {
  for (const name of await readdir(cacheDir)) {
    const full = join(cacheDir, name);
    if (name.startsWith(`${key}-`) && !name.includes(".tmp-") && full !== keep) {
      await rm(full, { recursive: true, force: true });
    }
  }
}
