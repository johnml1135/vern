import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export interface OpenProjectOptions {
  /** Directory the extension owns (globalStorage). Copies live under it. */
  cacheDir: string;
  /**
   * Older copies and leftover temp dirs are removed only when they are at least this old, so a
   * second window or a running engine still using the previous copy keeps it. Default 10 minutes.
   */
  pruneGraceMs?: number;
}

const DEFAULT_PRUNE_GRACE_MS = 10 * 60 * 1000;
const COPY_ATTEMPTS = 3;

export interface ProjectHandle {
  /** The original, never written. */
  readonly sourcePath: string;
  /** The copy to read; its WritingSystemStore sits next to it. */
  readonly cachedPath: string;
  /** mtime of the source when the copy was made. */
  readonly sourceMtimeMs: number;
  /** True when the source's mtime differs from the copy's. */
  isStale(): Promise<boolean>;
  /** Housekeeping failures of the last open or refresh (a stale copy that could not be pruned). The project still opened. */
  readonly problems: readonly string[];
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
  let problems: string[] = [];

  async function copyIfNeeded(): Promise<void> {
    const key = createHash("sha256").update(fwdataPath).digest("hex").slice(0, 16);
    for (let attempt = 1; ; attempt++) {
      const st = await stat(fwdataPath);
      const dir = join(opts.cacheDir, `${key}-${Math.round(st.mtimeMs)}`);
      const target = join(dir, basename(fwdataPath));
      if (!(await exists(target))) {
        const tmp = await copyToTemp(dir);
        // FieldWorks may have saved while we copied: the copy could be torn or newer than its key.
        const again = await stat(fwdataPath);
        if (again.mtimeMs !== st.mtimeMs || again.size !== st.size) {
          await rm(tmp, { recursive: true, force: true });
          if (attempt >= COPY_ATTEMPTS) {
            throw new Error(`${fwdataPath} kept changing while it was copied; try again.`);
          }
          continue;
        }
        try {
          await rename(tmp, dir);
        } catch (e) {
          await rm(tmp, { recursive: true, force: true });
          // Another window won the race for this mtime: reuse its copy.
          if (!(await exists(target))) throw e;
        }
      }
      sourceMtimeMs = st.mtimeMs;
      cachedPath = target;
      problems = await pruneOld(
        opts.cacheDir,
        key,
        dir,
        opts.pruneGraceMs ?? DEFAULT_PRUNE_GRACE_MS,
      );
      return;
    }
  }

  /** Copies into a temp dir unique to this call, so concurrent windows never share one. */
  async function copyToTemp(dir: string): Promise<string> {
    const tmp = `${dir}.tmp-${process.pid}-${randomUUID()}`;
    await mkdir(tmp, { recursive: true });
    try {
      await cp(fwdataPath, join(tmp, basename(fwdataPath)));
      try {
        await cp(join(dirname(fwdataPath), STORE), join(tmp, STORE), { recursive: true });
      } catch (e) {
        // A project without a store is fine; ws() falls back to the repository.
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    } catch (e) {
      await rm(tmp, { recursive: true, force: true });
      throw e;
    }
    return tmp;
  }

  await copyIfNeeded();

  return {
    sourcePath: fwdataPath,
    get cachedPath() {
      return cachedPath;
    },
    get problems() {
      return problems;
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

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Drops older copies of the same project and crashed temp dirs, but only those at least `graceMs`
 * old: another window may still be reading the previous copy or running an engine on it. Other
 * projects' copies stay.
 */
async function pruneOld(
  cacheDir: string,
  key: string,
  keep: string,
  graceMs: number,
): Promise<string[]> {
  // Housekeeping must never fail the open: report anything but "already gone" and carry on.
  const problems: string[] = [];
  const note = (what: string, e: unknown) => {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return; // another window pruned it
    problems.push(`Could not prune ${what}: ${e instanceof Error ? e.message : String(e)}`);
  };
  let names: string[] = [];
  try {
    names = await readdir(cacheDir);
  } catch (e) {
    note(cacheDir, e);
  }
  const now = Date.now();
  for (const name of names) {
    const full = join(cacheDir, name);
    if (!name.startsWith(`${key}-`) || full === keep) continue;
    try {
      if (now - (await stat(full)).mtimeMs >= graceMs) {
        await rm(full, { recursive: true, force: true });
      }
    } catch (e) {
      note(full, e);
    }
  }
  return problems;
}
