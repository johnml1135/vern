import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { moduleKey, save, storeFor, use } from "../.stile/link-modules.mjs";

const here = dirname(dirname(fileURLToPath(import.meta.url)));
// Stands in for the reflink copy where the test is about something else, so it runs on any file system.
const plain = (from: string, to: string) => {
  mkdirSync(dirname(to), { recursive: true });
  execFileSync("cp", ["-a", from, to]);
};

const made: string[] = [];
const temp = (parent = tmpdir()) => {
  const dir = realpathSync(mkdtempSync(join(parent, "vern-link-")));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** A made-up checkout: one workspace, its link, a package, a nested node_modules. */
function checkout(root: string, lockExtra = "") {
  const lock = { packages: { "node_modules/@v/a": { link: true, resolved: "packages/a" } } };
  write(join(root, "package.json"), "{}");
  write(join(root, "package-lock.json"), JSON.stringify(lock) + lockExtra);
  write(join(root, "packages/a/package.json"), '{"name":"@v/a"}');
  return root;
}
function install(root: string) {
  write(join(root, "node_modules/dep/index.js"), "dep");
  write(join(root, "node_modules/.package-lock.json"), "{}");
  write(join(root, "packages/a/node_modules/own/index.js"), "own");
  mkdirSync(join(root, "node_modules/@v"), { recursive: true });
  symlinkSync("../../packages/a", join(root, "node_modules/@v/a"));
}
const installed = (root: string) => {
  checkout(root);
  install(root);
  return root;
};
const inode = (path: string) => statSync(path).ino;

/** A folder to work in where reflinks work: the temporary one, or else this checkout's node_modules. */
function reflinkParent() {
  return [tmpdir(), join(here, "node_modules")].find((parent) => {
    const dir = temp(parent);
    writeFileSync(join(dir, "a"), "a");
    return spawnSync("cp", ["--reflink=always", join(dir, "a"), join(dir, "b")]).status === 0;
  });
}
const NO_REFLINK = "no reflink here (it needs btrfs or XFS), as on CI";

/** A made-up main clone with this hook, and worktrees of it where `npm` is the given script. */
function hookRepository(script: string, parent?: string) {
  const repo = temp(parent);
  const clone = join(repo, "clone");
  checkout(clone);
  for (const file of [".stile/link-modules.mjs", ".stile/on-worktree-new"]) {
    write(join(clone, file), readFileSync(join(here, file), "utf8"));
  }
  write(join(clone, ".nvmrc"), process.versions.node.split(".")[0]);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: clone });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "c");
  const npm = join(repo, "bin/npm");
  write(npm, `#!/bin/sh\n${script}`);
  chmodSync(npm, 0o755);
  const hook = (name: string) => {
    const worktree = join(repo, name);
    git("worktree", "add", "-q", "--detach", worktree);
    const env = { ...process.env, PATH: `${dirname(npm)}:${process.env.PATH}` };
    delete env.VERN_WORKTREE_INSTALL;
    const r = spawnSync("bash", [".stile/on-worktree-new"], { cwd: worktree, env });
    return { worktree, status: r.status, said: r.stdout.toString().trim() };
  };
  return { clone, hook };
}
// Installs the made-up tree, and records what it was asked.
const INSTALLS = `echo "$*" > npm-args
mkdir -p node_modules/dep node_modules/@v && echo dep > node_modules/dep/index.js
ln -s ../../packages/a node_modules/@v/a
`;

describe.skipIf(process.platform === "win32")("shared node_modules (#619)", () => {
  it("keys on the lock file, the workspace manifests, Node, platform and arch", () => {
    const root = checkout(temp());
    const runtime = { node: "v24.1.0", platform: "linux", arch: "x64" };
    const key = moduleKey(root, runtime);
    expect(moduleKey(checkout(temp()), runtime)).toBe(key);
    for (const other of [{ node: "v24.1.1" }, { platform: "darwin" }, { arch: "arm64" }]) {
      expect(moduleKey(root, { ...runtime, ...other })).not.toBe(key);
    }
    write(join(root, "packages/a/package.json"), '{"name":"@v/a","version":"2"}');
    const bumped = moduleKey(root, runtime);
    expect(bumped).not.toBe(key);
    write(join(root, "package-lock.json"), `${readFileSync(join(root, "package-lock.json"))} `);
    expect(moduleKey(root, runtime)).not.toBe(bumped);
  });

  it("copies the saved tree into a new checkout, with its own workspace links", () => {
    const first = installed(temp());
    const store = temp();
    save(first, store, plain);
    const second = checkout(temp());
    expect(use(second, store, plain)).toContain("reflink copy");
    for (const file of ["node_modules/dep/index.js", "packages/a/node_modules/own/index.js"]) {
      expect(readFileSync(join(second, file), "utf8")).toBe(
        readFileSync(join(first, file), "utf8"),
      );
    }
    expect(realpathSync(join(second, "node_modules/@v/a"))).toBe(join(second, "packages/a"));
  });

  it("leaves the shared copy as it was when a worktree's file is written", ({ skip }) => {
    const parent = reflinkParent();
    skip(!parent, NO_REFLINK);
    const first = installed(temp(parent));
    const store = temp(parent);
    save(first, store);
    const second = checkout(temp(parent));
    use(second, store);
    const file = "node_modules/dep/index.js";
    const shared = join(store, moduleKey(second), "tree", file);
    expect(inode(join(second, file))).not.toBe(inode(shared));
    // In place, as a tool that patches a dependency would.
    writeFileSync(join(second, file), "changed", { flag: "r+" });
    expect(readFileSync(shared, "utf8")).toBe("dep");
    expect(readFileSync(join(first, file), "utf8")).toBe("dep");
  });

  it("says why and leaves nothing when there is no copy, or a damaged one", () => {
    const store = temp();
    const second = checkout(temp());
    expect(() => use(second, store, plain)).toThrow("no shared copy");
    const first = installed(temp());
    save(first, store, plain);
    const key = moduleKey(second);
    rmSync(join(store, key, "tree/node_modules/dep/index.js"));
    expect(() => use(second, store, plain)).toThrow("incomplete");
    expect(existsSync(join(second, "node_modules"))).toBe(false);
    expect(existsSync(join(second, "packages/a/node_modules"))).toBe(false);
    expect(existsSync(join(store, key))).toBe(false);
  });

  it("removes a copy that lost its tree, so that the next save makes it again", () => {
    const first = installed(temp());
    const store = temp();
    save(first, store, plain);
    const key = moduleKey(first);
    rmSync(join(store, key, "tree"), { recursive: true });
    write(join(store, "beside"), "x");
    expect(() => use(checkout(temp()), store, plain)).toThrow("is incomplete, removed it");
    expect(readdirSync(store)).toEqual(["beside"]);
    expect(save(first, store, plain)).toContain("saved shared copy");
  });

  it("keeps a good install when old copies cannot be deleted, and says so in its line", () => {
    const first = installed(temp());
    const store = temp();
    // Listed, but gone when looked at: as when another run removes it meanwhile.
    symlinkSync("nowhere", join(store, ".tmp-gone"));
    expect(save(first, store, plain)).toMatch(
      /^saved shared copy .*; old copies not removed: ENOENT/,
    );
    const second = checkout(temp());
    expect(use(second, store, plain)).toMatch(/^node_modules: .*; old copies not removed: ENOENT/);
    expect(existsSync(join(second, "node_modules/dep/index.js"))).toBe(true);
  });

  it("never offers an interrupted copy, and removes old leftovers", () => {
    const first = installed(temp());
    const store = temp();
    let calls = 0;
    const dies = (from: string, to: string) => {
      if (calls++) throw new Error("interrupted");
      mkdirSync(to, { recursive: true });
      expect(from).toContain("node_modules");
    };
    expect(() => save(first, store, dies)).toThrow("interrupted");
    expect(readdirSync(store)).toEqual([]);
    // A killed run cannot clean up: its temporary folder stays.
    write(join(store, ".tmp-1-dead/tree/node_modules/dep/index.js"), "dep");
    expect(() => use(checkout(temp()), store, plain)).toThrow("no shared copy");
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(join(store, ".tmp-1-dead"), old, old);
    save(first, store, plain);
    expect(readdirSync(store)).toEqual([moduleKey(first)]);
  });

  it("keeps the two copies used last and only deletes its own", () => {
    const store = temp();
    write(join(store, "f".repeat(64), "someone-elses"), "x");
    const roots = [" ", "  ", "   "].map((extra) => {
      const root = checkout(temp(), extra);
      install(root);
      return root;
    });
    const [a, b, c] = roots.map((root) => moduleKey(root));
    save(roots[0], store, plain);
    save(roots[1], store, plain);
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(store, b, "manifest.json"), old, old);
    save(roots[2], store, plain);
    expect(readdirSync(store).sort()).toEqual([a, c, "f".repeat(64)].sort());
    // Deleting a copy leaves the checkouts made from it whole.
    expect(readFileSync(join(roots[1], "node_modules/dep/index.js"), "utf8")).toBe("dep");
  });

  it("keeps the copy and installs nothing when the copy cannot be made", () => {
    const first = installed(temp());
    const store = temp();
    save(first, store, plain);
    const second = checkout(temp());
    const fails = (_from: string, to: string) => {
      mkdirSync(to, { recursive: true });
      throw new Error("reflink copy failed");
    };
    expect(() => use(second, store, fails)).toThrow("reflink copy failed");
    expect(existsSync(join(second, "node_modules"))).toBe(false);
    expect(existsSync(join(store, moduleKey(second)))).toBe(true);
  });

  it("installs once through the hook, then copies for the next worktree where it can", () => {
    const parent = reflinkParent();
    const { clone, hook } = hookRepository(INSTALLS, parent);
    const one = hook("one");
    expect(one.status).toBe(0);
    expect(one.said).toMatch(/^npm ci: ok .*no copy used: no shared copy /);
    expect(one.said.split("\n")).toHaveLength(1);
    const two = hook("two");
    expect(two.status).toBe(0);
    expect(storeFor(two.worktree)).toBe(join(clone, ".git/vern-modules"));
    if (parent) {
      expect(one.said).toContain("saved shared copy");
      expect(two.said).toMatch(/^node_modules: reflink copy of shared copy/);
    } else {
      expect(one.said).toContain("not saved: reflink copy failed");
      expect(two.said).toMatch(/^npm ci: ok /);
    }
    expect(readFileSync(join(two.worktree, "node_modules/dep/index.js"), "utf8")).toBe("dep\n");
  });

  it("asks npm for every package, whatever the environment leaves out", () => {
    const { worktree, status } = hookRepository(INSTALLS).hook("one");
    expect(status).toBe(0);
    const args = readFileSync(join(worktree, "npm-args"), "utf8").trim().split(" ");
    expect(args).toEqual(expect.arrayContaining(["ci", "--include=dev", "--include=optional"]));
  });

  it("fails the hook, and saves nothing, when npm ci fails", () => {
    const { clone, hook } = hookRepository("echo broken; exit 1\n");
    const { status, said } = hook("one");
    expect(status).toBe(1);
    expect(said).toContain("npm ci FAILED");
    expect(existsSync(join(clone, ".git/vern-modules"))).toBe(false);
  });
});
