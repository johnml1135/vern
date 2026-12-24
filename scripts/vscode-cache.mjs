// One copy of each VS Code version for window tests, shared by every clone and worktree of this machine (#657):
// `$VERN_VSCODE_CACHE`, else the user's cache folder. User data and extensions stay in each worktree's `.vscode-test`,
// where @vscode/test-electron puts them whatever its cache path is.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { downloadAndUnzipVSCode } from "@vscode/test-electron";

const RELEASES = "https://update.code.visualstudio.com/api/releases/stable";
// What @vscode/test-electron writes into an installation once it is whole.
const COMPLETE = "is-complete";
// Ours alone: VERN_VSCODE_CACHE may name a folder that holds other things, and these are deleted.
const STAGING = "vern-vscode-staging-";
/** Old versions are removed when a new one is installed; the one before it stays for runs that already use it. */
const KEEP = 2;
const DAY_MS = 24 * 60 * 60 * 1000;
// Waits before the second and third try of a lookup or a download: a network that is down for a moment is common.
const RETRY_WAITS_MS = [2_000, 5_000];
const TRIES = RETRY_WAITS_MS.length + 1;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export function vscodeCachePath(env = process.env, platform = process.platform, home = homedir()) {
  if (env.VERN_VSCODE_CACHE) return env.VERN_VSCODE_CACHE;
  let base = env.XDG_CACHE_HOME || join(home, ".cache");
  if (platform === "darwin") base = join(home, "Library", "Caches");
  if (platform === "win32") base = env.LOCALAPPDATA || join(home, "AppData", "Local");
  return join(base, "vern-vscode");
}

// @vscode/test-electron's name for this machine's build; it does not export it.
function buildPlatform() {
  const arm = process.arch === "arm64";
  if (process.platform === "darwin") return arm ? "darwin-arm64" : "darwin";
  if (process.platform === "win32") return arm ? "win32-arm64-archive" : "win32-x64-archive";
  if (process.arch === "arm") return "linux-armhf";
  return arm ? "linux-arm64" : "linux-x64";
}

const newestFirst = (a, b) => b.localeCompare(a, "en", { numeric: true });

/** Every version of this platform that has a folder in the cache, whole or not. */
function folders(cache, platform) {
  const prefix = `vscode-${platform}-`;
  return readdirSync(cache)
    .filter((n) => n.startsWith(prefix) && /^[0-9.]+$/.test(n.slice(prefix.length)))
    .map((n) => n.slice(prefix.length));
}

const isComplete = (cache, platform, version) =>
  existsSync(join(cache, `vscode-${platform}-${version}`, COMPLETE));

/** The complete versions, newest first. */
const installed = (cache, platform) =>
  folders(cache, platform)
    .filter((v) => isComplete(cache, platform, v))
    .sort(newestFirst);

// The proxy settings npm_config_proxy and npm_config_https_proxy are not read here (the library's download does read
// them): behind such a proxy this fails, and a run with an empty cache with it.

/**
 * Runs `step` up to TRIES times. Each failed try is reported with console.warn, naming `what` and the reason; after the
 * last one the error names `what` again and keeps the original as its cause.
 */
async function attempt(what, step, wait) {
  for (let n = 1; ; n++) {
    try {
      return await step();
    } catch (e) {
      const reason = e.message || e.code || String(e);
      if (n === TRIES) {
        console.warn(`${what} failed (try ${n} of ${TRIES}): ${reason}`);
        throw new Error(`${what} failed ${TRIES} times: ${reason}`, { cause: e });
      }
      console.warn(`${what} failed (try ${n} of ${TRIES}): ${reason}; trying again`);
      await wait(RETRY_WAITS_MS[n - 1]);
    }
  }
}

async function latestStable(cache, platform, wait) {
  try {
    return await attempt(
      `lookup at ${RELEASES}`,
      async () => {
        const response = await fetch(`${RELEASES}?released=true`, {
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return (await response.json())[0];
      },
      wait,
    );
  } catch (e) {
    const [local] = installed(cache, platform);
    if (!local) throw e;
    console.warn(`cannot ask for the newest VS Code (${e.message}): using ${local}`);
    return local;
  }
}

// Cleanup never fails a run: an entry may vanish under it, and Windows refuses to delete a file in use.
function cleanup(path, work) {
  try {
    work();
  } catch (e) {
    console.warn(`VS Code cache: could not clean up ${path} (${e.code ?? e.message})`);
  }
}

const remove = (path) => rmSync(path, { recursive: true, force: true });

function prune(cache, platform, used) {
  const keep = new Set([used, ...installed(cache, platform).slice(0, KEEP)]);
  // A folder with no marker is what a removal that stopped part-way left: no run builds under this name.
  for (const version of folders(cache, platform)) {
    if (keep.has(version)) continue;
    const path = join(cache, `vscode-${platform}-${version}`);
    cleanup(path, () => {
      // The marker first, so that a half-removed copy is not taken for a whole one.
      rmSync(join(path, COMPLETE), { force: true });
      remove(path);
    });
  }
  // Left by a run that was killed while it downloaded.
  for (const name of readdirSync(cache)) {
    if (!name.startsWith(STAGING)) continue;
    const path = join(cache, name);
    cleanup(path, () => {
      if (Date.now() - lstatSync(path).mtimeMs > DAY_MS) remove(path);
    });
  }
}

/**
 * The executable of VS Code `version` ("stable" or a number), downloaded first if the cache has none. The library
 * unpacks straight into its final folder, removing what is there, so two runs on an empty cache would destroy each
 * other's files: each downloads into a folder of its own and renames it into place, and the first one wins.
 */
export async function ensureVSCode(
  version = "stable",
  {
    cache = vscodeCachePath(),
    platform = buildPlatform(),
    download = downloadAndUnzipVSCode,
    latest = latestStable,
    wait = sleep,
  } = {},
) {
  // `vscode-test --code-version` would be silently ignored: the configs name the executable themselves.
  if (process.argv.some((a) => /^--code-?version/i.test(a)))
    throw new Error("--code-version is not supported: these tests run the newest stable VS Code");
  mkdirSync(cache, { recursive: true });
  const number = version === "stable" ? await latest(cache, platform, wait) : version;
  const name = `vscode-${platform}-${number}`;
  const final = join(cache, name);
  if (!existsSync(join(final, COMPLETE))) {
    let staging;
    try {
      // Each try gets a folder of its own, empty: what a failed try left behind is removed first.
      await attempt(
        `download of VS Code ${number}`,
        async () => {
          if (staging) cleanup(staging, () => remove(staging));
          staging = mkdtempSync(join(cache, STAGING));
          await download({ version: number, platform, cachePath: staging });
        },
        wait,
      );
      // A folder without the marker is nobody's work in progress: only whole ones are renamed to this name.
      if (!existsSync(join(final, COMPLETE))) rmSync(final, { recursive: true, force: true });
      try {
        renameSync(join(staging, name), final);
      } catch (e) {
        if (!existsSync(join(final, COMPLETE))) throw e;
      }
    } finally {
      if (staging) cleanup(staging, () => remove(staging));
    }
  }
  prune(cache, platform, number);
  // Finds it there and only says where the executable is.
  return download({ version: number, platform, cachePath: cache });
}
