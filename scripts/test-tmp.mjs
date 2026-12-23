// One temporary folder per test run (#484). The tests make their own folders with mkdtemp(tmpdir()...) and never
// delete them; a run gets `vern-test-run-*` as its TMPDIR/TMP/TEMP, so every folder lands inside it, and removes it
// when the run ends (also when a test fails). A run that was killed leaves its folder: the next run sweeps ours
// that are more than a day old and whose run has ended (a marker file names the run's pid: a folder's mtime only
// moves when a top-level entry is added, so age alone would sweep a long or quiet live run). Cleanup never fails a run: a folder that cannot be removed (an open file on Windows)
// prints one line.
// The folder is in RAM (#622): /dev/shm when it is there, writable and has room, else the normal temp folder. The same
// rule on every system.
import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const RUN_PREFIX = "vern-test-run-";
const RAM_DIR = "/dev/shm";
/** Free room needed before a run goes to RAM: ample for the temporary folders, and far over a container's 64 MB default. */
const MIN_FREE_BYTES = 2 ** 30;
const DAY_MS = 24 * 60 * 60 * 1000;
// A nested runner (integration.mjs starting vscode-test) reuses its parent's folder and leaves the removal to it.
const OWNER_ENV = "VERN_TEST_RUN_TMP";
// The run's own marker: the pid of the process that made the folder. Only a live run keeps it fresh.
const OWNER_FILE = ".run-owner";

/** Where run folders go: `ram` when it is a writable folder with room, else `normal`. */
export function tmpBase({ ram = RAM_DIR, normal = tmpdir(), minFree = MIN_FREE_BYTES } = {}) {
  try {
    if (statSync(ram).isDirectory()) {
      accessSync(ram, constants.W_OK | constants.X_OK);
      const { bavail, bsize } = statfsSync(ram);
      if (bavail * bsize >= minFree) return ram;
    }
  } catch {
    // Not there, or not ours to write to.
  }
  return normal;
}

/** True when the folder's marker names a process that is still running (EPERM: it is, under another user). */
function runIsAlive(dir) {
  let pid;
  try {
    pid = Number.parseInt(readFileSync(join(dir, OWNER_FILE), "utf8"), 10);
  } catch {
    return false; // no marker (a folder from before markers, or a crash right after mkdtemp): age decides
  }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

/** Removes a folder without following symlinks (a link is unlinked, its target stays). Never throws. */
export function removeFolder(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    return true;
  } catch (e) {
    console.warn(
      `vern test tmp: could not remove ${dir} (${e.code ?? e.message}); delete it by hand.`,
    );
    return false;
  }
}

/** Removes `vern-test-run-*` folders in `base` that belong to this user and are older than maxAgeMs. */
export function sweepStale(base = tmpdir(), maxAgeMs = DAY_MS, now = Date.now()) {
  let removed = 0;
  let names;
  try {
    names = readdirSync(base);
  } catch {
    return 0;
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  for (const name of names) {
    if (!name.startsWith(RUN_PREFIX)) continue;
    const path = join(base, name);
    try {
      const st = lstatSync(path);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      if (uid !== undefined && st.uid !== uid) continue;
      if (now - st.mtimeMs <= maxAgeMs) continue;
      if (runIsAlive(path)) continue;
      if (removeFolder(path)) removed++;
    } catch {
      // Gone already, or not ours to look at: leave it.
    }
  }
  return removed;
}

/**
 * Starts a run: sweeps stale folders, makes this run's folder and points TMPDIR/TMP/TEMP at it, so that this
 * process, its workers and every child process inherit it. Returns { dir, finish }; finish() removes the folder
 * (a no-op when a parent runner owns it).
 */
export function startRunTmp(base) {
  if (process.env[OWNER_ENV]) return { dir: process.env[OWNER_ENV], finish() {} };
  const realBase = realpathSync(base ?? tmpBase());
  // Without a base of the caller's, an earlier run may have left its folder in either place.
  for (const place of new Set([realBase, ...(base ? [] : [tmpdir(), RAM_DIR])])) sweepStale(place);
  const dir = mkdtempSync(join(realBase, RUN_PREFIX));
  writeFileSync(join(dir, OWNER_FILE), String(process.pid));
  process.env[OWNER_ENV] = dir;
  process.env.TMPDIR = process.env.TMP = process.env.TEMP = dir;
  return {
    dir,
    finish() {
      delete process.env[OWNER_ENV];
      removeFolder(dir);
    },
  };
}

/** Runs a command with a run folder around it; returns its exit status. */
export function runWithTmp(command, args, options = {}) {
  const run = startRunTmp();
  try {
    const r = spawnSync(command, args, {
      stdio: "inherit",
      ...options,
      env: { ...process.env, ...options.env },
    });
    return r.status ?? 1;
  } finally {
    run.finish();
  }
}
