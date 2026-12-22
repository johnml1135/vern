import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { changedFiles, decide, HEAVY_TESTS, plan, READERS } from "./check-quick.mjs";

describe("check:quick's decision (#580)", () => {
  it("runs the heavy tests when the text readers changed", () => {
    for (const file of [
      "packages/extract/src/markdown.ts",
      "packages/extract/package.json",
      "packages/engine/src/words/extract.ts",
      "packages/engine/src/search/files.ts",
      "packages/engine/test/extract-parts.test.ts",
    ])
      expect(decide([file]).heavy, file).toBe(true);
  });

  it("leaves them out for a package.json change, and for docs only", () => {
    expect(decide(["package.json", "packages/vscode/package.json"]).heavy).toBe(false);
    expect(decide(["AGENTS.md", "docs/testing.md"])).toEqual({
      everything: false,
      heavy: false,
      lintAll: false,
    });
  });

  it("runs them, and lints everything, when the lock file changed", () => {
    expect(decide(["package-lock.json"])).toEqual({ everything: true, heavy: true, lintAll: true });
  });

  it("has heavy tests that exist", () => {
    for (const t of HEAVY_TESTS) expect(existsSync(t), t).toBe(true);
  });

  it("counts committed, uncommitted, deleted and new untracked files", () => {
    const root = mkdtempSync(join(tmpdir(), "vern-quick-"));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: root,
        encoding: "utf8",
        stdio: "pipe",
      });
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    };
    try {
      git("init", "-q");
      write("edited.ts", "1");
      write("gone.ts", "1");
      git("add", "-A");
      git("commit", "-qm", "base");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      write("committed.ts", "1");
      git("add", "-A");
      git("commit", "-qm", "work");
      write("edited.ts", "2");
      rmSync(join(root, "gone.ts"));
      write("packages/extract/test/new.test.ts", "1");
      const { files } = changedFiles(git);
      expect(files.sort()).toEqual([
        "committed.ts",
        "edited.ts",
        "gone.ts",
        "packages/extract/test/new.test.ts",
      ]);
      // A deleted file is not given to biome.
      const { commands, note } = plan(
        git,
        (f) => existsSync(join(root, f)),
        () => "",
      );
      const lint = commands.find((c) => c[1] === "biome");
      expect(lint).not.toContain("gone.ts");
      expect(lint).toContain("packages/extract/test/new.test.ts");
      for (const t of HEAVY_TESTS) expect(commands.at(-1)).not.toContain(t);
      expect(note).toMatch(/^check:quick: left out [^\n]*$/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves the six heavy files out of the test run, and says so", () => {
    const git = (...args: string[]) => (args[0] === "merge-base" ? "abc\n" : "");
    const { commands, note } = plan(
      git,
      () => true,
      () => "",
    );
    expect(commands.at(-1)?.filter((a) => a === "--exclude")).toHaveLength(HEAVY_TESTS.length);
    expect(note).toContain("heavy");
  });

  it("says it left nothing out when the lock file changed", () => {
    const git = (...args: string[]) =>
      args[0] === "merge-base" ? "abc\n" : args[0] === "diff" ? "package-lock.json\0" : "";
    expect(
      plan(
        git,
        () => true,
        () => "",
      ).note,
    ).toContain("left out no tests");
  });

  /** A plan for these changed files, when vitest itself would pick `picked`. */
  const planFor = (files: string[], picked = "") => {
    const git = (...args: string[]) =>
      args[0] === "merge-base" ? "abc\n" : args[0] === "diff" ? files.join("\0") : "";
    return plan(
      git,
      () => true,
      () => picked,
    );
  };

  it("brings in the tests that read or bundle what changed, which imports do not show", () => {
    for (const [file, test] of [
      ["packages/vscode/package.json", "packages/vscode/src/package-views.test.ts"],
      ["packages/vscode/src/extension.ts", "packages/vscode/src/webview-bundles.test.ts"],
      ["packages/vscode/src/features/search.ts", "packages/vscode/src/package-views.test.ts"],
      ["packages/engine/test/fixtures/basic.transcript.jsonl", "packages/engine/test/pool.test.ts"],
      ["docs/testing.md", "scripts/us-spelling.test.ts"],
    ] as const) {
      const { commands } = planFor([file]);
      expect(commands.at(-2), file).toContain(test);
      // Not a second time under --changed.
      expect(commands.at(-1), file).toContain(test);
    }
  });

  it("says when a change that is not prose reaches no test", () => {
    expect(planFor([".github/workflows/publish.yml"]).note).toContain("left out every test");
    expect(planFor([".github/workflows/publish.yml"], "a.test.ts\n").note).not.toContain(
      "every test",
    );
  });

  it("has every test that looks for repository files in its table", () => {
    const listed = [...READERS.flatMap((r) => r.tests), ...HEAVY_TESTS];
    for (const t of listed) expect(existsSync(t), t).toBe(true);
    // How a test finds the repository. Spelled so that this file does not match by its own pattern.
    const reads = /import\.meta|__dirn[a]me|esbu[i]ld/;
    const unlisted = ["apps", "packages", "scripts"]
      .flatMap((top) =>
        readdirSync(top, { recursive: true, encoding: "utf8" }).map((f) => `${top}/${f}`),
      )
      .filter(
        (f) => /\.test\.tsx?$/.test(f) && !/node_modules|\/(live|integration|suite)\//.test(f),
      )
      .filter((f) => reads.test(readFileSync(f, "utf8")) && !listed.includes(f));
    expect(unlisted, "add these to READERS in scripts/check-quick.mjs").toEqual([]);
  });

  it("does something, and does not exit 0, when started through a symlinked path", () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-quick-link-"));
    try {
      symlinkSync(process.cwd(), join(dir, "vern"), "junction");
      // No PATH: git cannot be found, so it turns to the full check, which cannot start either.
      const r = spawnSync(process.execPath, [join(dir, "vern/scripts/check-quick.mjs")], {
        encoding: "utf8",
        env: { PATH: "" },
      });
      expect(r.stdout).toContain("check:quick: left out nothing");
      expect(r.status).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs the full check when origin/main cannot be found", () => {
    const git = () => {
      throw new Error("fatal: Not a valid object name origin/main");
    };
    const { commands, note } = plan(
      git,
      () => true,
      () => "",
    );
    expect(commands).toEqual([["npm", "run", "check"]]);
    expect(note).toContain("left out nothing");
  });
});
