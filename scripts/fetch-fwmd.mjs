// Builds the pinned FieldWorks Markdown commit (fwmd.pin.json) for the integration suite, which loads it beside vern
// (#548, #569). A commit, not a release, so vern can follow FWMD without waiting for one; its dist/ is not committed,
// so it is built here. Test use only: vern ships and depends on none of it.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** The pin, refused unless it names one commit: a branch, a tag or a short sha can move or be ambiguous. */
export function checkPin(pin) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(pin.repo ?? "")) throw new Error(`fwmd.pin.json: no repo`);
  if (!/^[0-9a-f]{40}$/.test(pin.commit ?? ""))
    throw new Error(
      `fwmd.pin.json: commit must be a full 40-character sha, not ${JSON.stringify(pin.commit)}`,
    );
  return pin;
}

// npm sets npm_* for the script that runs this; a nested npm in another folder must not inherit them.
const env = () =>
  Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)));

function run(command, args, cwd) {
  // npm is a .cmd on Windows, which needs a shell.
  const r = spawnSync(command, args, {
    cwd,
    env: env(),
    stdio: "inherit",
    shell: process.platform === "win32" && command === "npm",
  });
  if (r.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (${r.status})`);
}

// A short GitHub or registry outage must not fail the integration job, which every PR runs.
async function retry(what, attempts = 3) {
  for (let n = 1; ; n++) {
    try {
      return what();
    } catch (e) {
      if (n === attempts) throw e;
      console.warn(`attempt ${n} of ${attempts} failed: ${e.message}`);
      await new Promise((r) => setTimeout(r, n * 2000));
    }
  }
}

const headOf = (dir) =>
  spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout?.trim();

/** Whether `dir` holds the whole build of `commit`; a damaged or half-removed cache folder is built again. */
export function builtAt(dir, commit) {
  const dist = join(dir, "packages", "vscode", "dist");
  return (
    ["extension.cjs", "webview.js", "webview.css", "check-worker.cjs"].every((f) =>
      existsSync(join(dist, f)),
    ) && headOf(dir) === commit
  );
}

/**
 * The built packages/vscode folder of the pinned commit, from `$VERN_FWMD_CACHE` (default ~/.cache/vern-fwmd) or
 * built into it.
 */
export async function fetchFwmd() {
  const pin = checkPin(
    JSON.parse(readFileSync(resolve(import.meta.dirname, "../fwmd.pin.json"), "utf8")),
  );
  const cache = process.env.VERN_FWMD_CACHE ?? join(homedir(), ".cache", "vern-fwmd");
  const node = process.versions.node.split(".")[0];
  const dir = join(cache, `${pin.commit}-${process.platform}-node${node}`);
  const extension = join(dir, "packages", "vscode");
  if (!builtAt(dir, pin.commit)) {
    mkdirSync(cache, { recursive: true });
    // Built beside its place and renamed there, so a build that stopped half way is never used.
    const tmp = mkdtempSync(join(cache, "build-"));
    try {
      run("git", ["init", "-q"], tmp);
      const url = `https://github.com/${pin.repo}`;
      await retry(() => run("git", ["fetch", "-q", "--depth", "1", url, pin.commit], tmp));
      run("git", ["checkout", "-q", "--detach", "FETCH_HEAD"], tmp);
      if (headOf(tmp) !== pin.commit) throw new Error(`fetched ${headOf(tmp)}, not ${pin.commit}`);
      // No install scripts: FWMD builds without them, and they would run third-party code in the CI job.
      await retry(() => run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], tmp));
      // The bundle alone: FWMD's full build also type-checks it, which its own CI has done.
      run("npm", ["run", "build:extension"], tmp);
      // Only the built bundle is loaded; the dependencies would be most of the cache.
      rmSync(join(tmp, "node_modules"), { recursive: true, force: true });
      for (const p of readdirSync(join(tmp, "packages")))
        rmSync(join(tmp, "packages", p, "node_modules"), { recursive: true, force: true });
      // Another run may have finished first, and its build may already be loaded: then this one is dropped.
      if (!builtAt(dir, pin.commit)) {
        rmSync(dir, { recursive: true, force: true });
        renameSync(tmp, dir);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  return extension;
}
