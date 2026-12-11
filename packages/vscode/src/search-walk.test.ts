import { describe, expect, it } from "vitest";
import { globToRegExp, parseGitignore, type WalkFs, walkFiles } from "./search-walk.ts";

/** A tree given as path -> text; a path ending in "/" is an empty folder. */
function treeFs(files: Record<string, string>): WalkFs {
  const paths = Object.keys(files);
  return {
    async list(dir) {
      const prefix = dir === "" ? "" : `${dir}/`;
      const seen = new Map<string, boolean>();
      for (const p of paths) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash < 0) seen.set(rest, false);
        else if (rest.slice(slash + 1) !== "") seen.set(rest.slice(0, slash), true);
        else seen.set(rest.slice(0, slash), true);
      }
      return [...seen].map(([name, isDir]) => ({ name, dir: isDir }));
    },
    async text(path) {
      return files[path];
    },
  };
}

const collect = async (g: AsyncGenerator<string>) => {
  const out: string[] = [];
  for await (const p of g) out.push(p);
  return out;
};

describe("globToRegExp", () => {
  it.each([
    ["**/node_modules", "a/b/node_modules", true],
    ["**/node_modules", "node_modules", true],
    ["**/node_modules", "a/node_modules_x", false],
    ["**/*.pyc", "x/y/z.pyc", true],
    ["*.json", "a/b.json", false],
    ["src/**", "src/a/b.ts", true],
    ["**/{a,b}.txt", "q/b.txt", true],
    ["a?c", "abc", true],
  ])("%s matches %s: %s", (glob, path, want) => {
    expect(globToRegExp(glob).test(path)).toBe(want);
  });
});

describe("parseGitignore", () => {
  it("reads patterns, negation, folder-only and anchored rules, and ignores comments", () => {
    const rules = parseGitignore("# c\n\nbuild/\n/top.txt\n*.log\n!keep.log\n");
    expect(rules.map((r) => [r.negate, r.dirOnly])).toEqual([
      [false, true],
      [false, false],
      [false, false],
      [true, false],
    ]);
  });
});

describe("walkFiles", () => {
  const fs = treeFs({
    "a.txt": "",
    "b.png": "",
    "docs/one.md": "",
    "docs/two.md": "",
    "docs/sub/three.md": "",
    "node_modules/x/y.txt": "",
    "gen/out.txt": "",
    "gen/keep.txt": "",
    "logs/run.log": "",
    ".gitignore": "gen/*\n!gen/keep.txt\n*.log\n",
    "other/.gitignore": "private.txt\n",
    "other/private.txt": "",
    "other/public.txt": "",
  });
  const wanted = (p: string) => /\.(txt|md|log)$/.test(p);

  it("yields wanted files in a stable order, folder files before subfolders", async () => {
    const all = await collect(walkFiles(fs, { wanted }));
    expect(all.slice(0, 4)).toEqual(["a.txt", "docs/one.md", "docs/two.md", "docs/sub/three.md"]);
    expect(all).toContain("logs/run.log");
  });

  it("skips folder names and files.exclude / search.exclude globs", async () => {
    const all = await collect(
      walkFiles(fs, { wanted, skipDirs: ["node_modules"], excludeGlobs: ["**/sub", "logs"] }),
    );
    expect(all).not.toContain("node_modules/x/y.txt");
    expect(all).not.toContain("docs/sub/three.md");
    expect(all).not.toContain("logs/run.log");
    expect(all).toContain("docs/two.md");
  });

  it("honours .gitignore at the root and in a folder, with negation", async () => {
    const all = await collect(walkFiles(fs, { wanted, useIgnoreFiles: true }));
    expect(all).not.toContain("gen/out.txt");
    expect(all).toContain("gen/keep.txt");
    expect(all).not.toContain("logs/run.log");
    expect(all).not.toContain("other/private.txt");
    expect(all).toContain("other/public.txt");
  });

  it("stops when aborted, and holds no more than one listing at a time", async () => {
    const ac = new AbortController();
    let lists = 0;
    const counting: WalkFs = {
      ...fs,
      async list(d) {
        lists++;
        return fs.list(d);
      },
    };
    const out: string[] = [];
    for await (const p of walkFiles(counting, { wanted, signal: ac.signal })) {
      out.push(p);
      ac.abort();
    }
    expect(out).toEqual(["a.txt"]);
    expect(lists).toBe(1);
  });
});
