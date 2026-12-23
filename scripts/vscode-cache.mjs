// One copy of each VS Code version for window tests, shared by every clone and worktree of this machine (#657):
// `$VERN_VSCODE_CACHE`, else the user's cache folder. User data and extensions stay in each worktree's `.vscode-test`,
// where @vscode/test-electron puts them whatever its cache path is.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { downloadAndUnzipVSCode } from "@vscode/test-electron";

const RELEASES = "https://update.code.visualstudio.com/api/releases/stable";
// What @vscode/test-electron writes into an installation once it is whole.
const COMPLETE = "is-complete";
const STAGING = "staging-";
/** Old versions are removed when a new one is installed; the one before it stays for runs that already use it. */
const KEEP = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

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

/** The complete versions of this platform in the cache, newest first. */
function installed(cache, platform) {
  const prefix = `vscode-${platform}-`;
  return readdirSync(cache)
    .filter((n) => n.startsWith(prefix) && /^[0-9.]+$/.test(n.slice(prefix.length)))
    .filter((n) => existsSync(join(cache, n, COMPLETE)))
    .map((n) => n.slice(prefix.length))
    .sort(newestFirst);
}

async function latestStable(cache, platform) {
  try {
    const response = await fetch(`${RELEASES}?released=true`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`${RELEASES}: HTTP ${response.status}`);
    return (await response.json())[0];
  } catch (e) {
    const [local] = installed(cache, platform);
    if (!local) throw e;
    console.warn(`cannot ask for the newest VS Code (${e.message}): using ${local}`);
    return local;
  }
}

function prune(cache, platform, used) {
  for (const version of installed(cache, platform).slice(KEEP))
    if (version !== used)
      rmSync(join(cache, `vscode-${platform}-${version}`), { recursive: true, force: true });
  // Left by a run that was killed while it downloaded.
  for (const name of readdirSync(cache)) {
    const path = join(cache, name);
    if (name.startsWith(STAGING) && Date.now() - statSync(path).mtimeMs > DAY_MS)
      rmSync(path, { recursive: true, force: true });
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
  } = {},
) {
  mkdirSync(cache, { recursive: true });
  const number = version === "stable" ? await latest(cache, platform) : version;
  const name = `vscode-${platform}-${number}`;
  const final = join(cache, name);
  if (!existsSync(join(final, COMPLETE))) {
    const staging = mkdtempSync(join(cache, STAGING));
    try {
      await download({ version: number, platform, cachePath: staging });
      // A folder without the marker is nobody's work in progress: only whole ones are renamed to this name.
      if (!existsSync(join(final, COMPLETE))) rmSync(final, { recursive: true, force: true });
      try {
        renameSync(join(staging, name), final);
      } catch (e) {
        if (!existsSync(join(final, COMPLETE))) throw e;
      }
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    prune(cache, platform, number);
  }
  // Finds it there and only says where the executable is.
  return download({ version: number, platform, cachePath: cache });
}
