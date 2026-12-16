// One temporary folder per test run (#484). The tests make their own folders with mkdtemp(tmpdir()...) and never
// delete them; a run gets `vern-test-run-*` as its TMPDIR/TMP/TEMP, so every folder lands inside it, and removes it
// when the run ends (also when a test fails). A run that was killed leaves its folder: the next run sweeps ours
// that are more than a day old. Cleanup never fails a run: a folder that cannot be removed (an open file on Windows)
// prints one line.
import { spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const RUN_PREFIX = "vern-test-run-";
const DAY_MS = 24 * 60 * 60 * 1000;
// A nested runner (integration.mjs starting vscode-test) reuses its parent's folder and leaves the removal to it.
const OWNER_ENV = "VERN_TEST_RUN_TMP";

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
export function startRunTmp(base = tmpdir()) {
  if (process.env[OWNER_ENV]) return { dir: process.env[OWNER_ENV], finish() {} };
  const realBase = realpathSync(base);
  sweepStale(realBase);
  const dir = mkdtempSync(join(realBase, RUN_PREFIX));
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
