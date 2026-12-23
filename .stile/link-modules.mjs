// One installed node_modules per lock file, Node and platform, in <main clone>/.git/vern-modules (#619). Each worktree
// takes it as reflink copies: the data is shared, the files are its own, so writing one changes only that worktree.
// `.stile/on-worktree-new` runs `use`, and after an `npm ci`, `save`. Any doubt throws, and the hook installs as usual.
// A file system without reflinks is such a doubt.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MADE_BY = "vern link-modules";
const KEEP = 2;
const STALE_TMP_MS = 60 * 60 * 1000;
/** The workspaces npm links, from the lock file: `[link in node_modules, folder it points to]`. */
function workspaceLinks(root) {
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  return Object.entries(lock.packages ?? {})
    .filter(([, entry]) => entry.link)
    .map(([link, entry]) => [link, entry.resolved])
    .sort(([a], [b]) => (a < b ? -1 : 1));
}

/** Names what an install depends on. */
export function moduleKey(
  root,
  runtime = { node: process.version, platform: process.platform, arch: process.arch },
) {
  const hash = createHash("sha256");
  const add = (text) => hash.update(`${Buffer.byteLength(text)}:${text}`);
  const manifests = workspaceLinks(root).map(([, dir]) => `${dir}/package.json`);
  for (const file of ["package-lock.json", "package.json", ...manifests]) {
    add(file);
    add(readFileSync(join(root, file), "utf8"));
  }
  add(`${runtime.node} ${runtime.platform} ${runtime.arch}`);
  return hash.digest("hex");
}

/** In the main clone's .git, which every worktree of it shares. */
export function storeFor(root) {
  const args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error("git does not say where the main clone is");
  return join(r.stdout.trim(), "vern-modules");
}

/** The root's node_modules and each workspace's own, those that exist, as paths from the root. */
function moduleDirs(root) {
  const workspaces = workspaceLinks(root).map(([, dir]) => join(dir, "node_modules"));
  return ["node_modules", ...workspaces].filter((dir) => existsSync(join(root, dir)));
}

/** Every file and symlink under `dir`, never following a link. */
function* entries(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* entries(path);
    else yield [path, entry];
  }
}

function measure(base, dirs) {
  let files = 0;
  let bytes = 0;
  for (const dir of dirs) {
    for (const [path, entry] of entries(join(base, dir))) {
      files++;
      if (entry.isFile()) bytes += lstatSync(path).size;
    }
  }
  return { files, bytes };
}

// -a keeps the times too, by which npm knows that its node_modules/.package-lock.json is still true.
function reflinkTree(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  const r = spawnSync("cp", ["-a", "--reflink=always", from, to], { encoding: "utf8" });
  if (r.status !== 0) {
    throw new Error(`reflink copy failed: ${(r.stderr || String(r.error)).split("\n")[0]}`);
  }
}

function readManifest(copy) {
  try {
    const manifest = JSON.parse(readFileSync(join(copy, "manifest.json"), "utf8"));
    return manifest.madeBy === MADE_BY ? manifest : undefined;
  } catch {
    return undefined;
  }
}

/** Renamed first, so nobody takes a half-deleted copy for a whole one. */
function discard(store, path) {
  const doomed = join(store, `.tmp-delete-${randomBytes(6).toString("hex")}`);
  try {
    renameSync(path, doomed);
  } catch {
    return; // Another run got there first.
  }
  rmSync(doomed, { recursive: true, force: true });
}

/** Keeps the copy just used and the newest other one; removes only what this script made. */
function prune(store, current) {
  const copies = [];
  for (const name of readdirSync(store)) {
    const path = join(store, name);
    if (name.startsWith(".tmp-")) {
      if (Date.now() - statSync(path).mtimeMs > STALE_TMP_MS) {
        rmSync(path, { recursive: true, force: true });
      }
    } else if (name !== current && /^[0-9a-f]{64}$/.test(name) && readManifest(path)) {
      copies.push({ path, used: statSync(join(path, "manifest.json")).mtimeMs });
    }
  }
  copies.sort((a, b) => b.used - a.used);
  for (const { path } of copies.slice(KEEP - 1)) discard(store, path);
}

/** `prune`, whose failure must not undo the install it follows: returns what to add to the line. */
function tidy(store, current) {
  try {
    prune(store, current);
    return "";
  } catch (e) {
    return `; old copies not removed: ${String(e.message).split("\n")[0]}`;
  }
}

/** Saves what `npm ci` just installed in `root`, unless there is a copy for its key already. */
export function save(root, store = storeFor(root), clone = reflinkTree) {
  const key = moduleKey(root);
  const copy = join(store, key);
  if (readManifest(copy)) return `shared copy ${key.slice(0, 12)} was already there`;
  mkdirSync(store, { recursive: true });
  const tmp = join(store, `.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
  try {
    const tree = join(tmp, "tree");
    const dirs = moduleDirs(root);
    for (const dir of dirs) clone(join(root, dir), join(tree, dir));
    const manifest = { madeBy: MADE_BY, dirs, ...measure(tree, dirs) };
    writeFileSync(join(tmp, "manifest.json"), JSON.stringify(manifest));
    try {
      renameSync(tmp, copy);
    } catch (e) {
      // Another worktree made the same copy meanwhile.
      if (!readManifest(copy)) throw e;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return `saved shared copy ${key.slice(0, 12)}${tidy(store, key)}`;
}

/** Gives `root` its node_modules from the shared copy, or throws saying why not, leaving none behind. */
export function use(root, store = storeFor(root), clone = reflinkTree) {
  const key = moduleKey(root);
  const copy = join(store, key);
  if (!existsSync(copy)) throw new Error(`no shared copy ${key.slice(0, 12)} yet`);
  const manifest = readManifest(copy);
  const made = [];
  let incomplete = !manifest?.dirs.every((dir) => existsSync(join(copy, "tree", dir)));
  try {
    if (!incomplete) {
      for (const dir of manifest.dirs) {
        const to = join(root, dir);
        rmSync(to, { recursive: true, force: true });
        made.push(to);
        clone(join(copy, "tree", dir), to);
      }
      const { files, bytes } = measure(root, manifest.dirs);
      incomplete = files !== manifest.files || bytes !== manifest.bytes;
    }
    if (incomplete) throw new Error(`shared copy ${key.slice(0, 12)} is incomplete, removed it`);
    for (const [link, dir] of workspaceLinks(root)) {
      if (realpathSync(join(root, link)) !== realpathSync(join(root, dir))) {
        throw new Error(`${link} does not point into this worktree`);
      }
    }
    const now = new Date();
    utimesSync(join(copy, "manifest.json"), now, now);
  } catch (e) {
    for (const path of made) rmSync(path, { recursive: true, force: true });
    if (incomplete) discard(store, copy);
    throw e;
  }
  return `node_modules: reflink copy of shared copy ${key.slice(0, 12)} (node ${process.version})${tidy(store, key)}`;
}

function main(command) {
  const run = { use, save }[command];
  try {
    if (!run) throw new Error("usage: node .stile/link-modules.mjs use|save");
    console.log(run(process.cwd()));
  } catch (e) {
    console.log(String(e.message).split("\n")[0]);
    process.exitCode = 1;
  }
}

// Real paths: through a symlink the two differ, and doing nothing would exit 0.
const real = (path) => (path && existsSync(path) ? realpathSync(path) : "");
if (real(process.argv[1]) === real(fileURLToPath(import.meta.url))) main(process.argv[2]);
