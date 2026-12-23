import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  EXACT_STEP,
  isDocument,
  JOBS,
  plan,
  removeDocuments,
  runsEverything,
  summary,
} from "./ci-plan.mjs";
import recorded from "./fixtures/ci-plan.recorded.json" with { type: "json" };

const REPO = "johnml1135/vern";
const BRANCH = "a-branch";

/** A recorded run of `sha`, with the recorded jobs: the plan job marked exact, and `ran` successful, the rest skipped. */
function runOf(sha: string, ran: readonly string[] = JOBS, exact = true) {
  const run = { ...recorded.run, id: Number.parseInt(sha, 36), head_sha: sha, head_branch: BRANCH };
  const jobs = recorded.jobs.jobs.map((j) => ({
    ...j,
    conclusion: ran.includes(j.name) ? "success" : "skipped",
  }));
  const steps = [{ name: EXACT_STEP, conclusion: exact ? "success" : "skipped" }];
  return { run, jobs: [...jobs, { name: "plan", conclusion: "success", steps }] };
}

type Run = ReturnType<typeof runOf>;
type Changes = { status?: string; files: string[] };

/** The GitHub API, answering from these runs and these differences between commits ("base...head"). */
function github(runs: Run[], changes: Record<string, Changes> = {}, trees = ["t", "t"]) {
  const asked: string[] = [];
  const api = async (path: string) => {
    asked.push(path);
    const url = new URL(path, "https://api.invalid/");
    const at = url.pathname.replace(`/repos/${REPO}/`, "");
    if (at.startsWith("git/commits/"))
      return { ...recorded.commit, tree: { sha: trees[at.endsWith("/merge") ? 0 : 1] } };
    if (at.startsWith("compare/")) {
      const answer = changes[at.slice("compare/".length)];
      if (!answer) throw new Error(`GET ${path} answered 404`);
      return {
        status: answer.status ?? "ahead",
        files: answer.files.map((filename) => ({ filename, status: "modified" })),
      };
    }
    if (at === "actions/workflows/ci.yml/runs") {
      const sha = url.searchParams.get("head_sha");
      return { workflow_runs: runs.map((r) => r.run).filter((r) => !sha || r.head_sha === sha) };
    }
    const id = Number(/^actions\/runs\/(\d+)\/jobs$/.exec(at)?.[1]);
    const found = runs.find((r) => r.run.id === id);
    if (!found) throw new Error(`GET ${path} answered 404`);
    return { jobs: found.jobs };
  };
  return { api, asked };
}

const pullRequest = (api: (path: string) => Promise<unknown>, from = REPO) =>
  plan({
    api,
    repo: REPO,
    eventName: "pull_request",
    ref: "refs/pull/1/merge",
    sha: "merge",
    event: { pull_request: { head: { sha: "head", ref: BRANCH, repo: { full_name: from } } } },
  });

const pushMain = (api: (path: string) => Promise<unknown>, forced = false) =>
  plan({
    api,
    repo: REPO,
    eventName: "push",
    ref: "refs/heads/main",
    sha: "after",
    event: { before: "before", after: "after", forced },
  });

const docs = { files: ["docs/testing.md", "docs/images/a.png", "README.md"] };

describe("which paths count", () => {
  it("takes as a document only a .md, .png or .svg that no skipped job reads", () => {
    for (const p of ["docs/a.md", "README.md", "docs/images/a.png", "AGENTS.md", "a.svg"])
      expect(isDocument(p), p).toBe(true);
    for (const p of [
      "docs/a.json",
      "scripts/a.mjs",
      "packages/vscode/README.md",
      "packages/vscode/media/icon.png",
      ".github/pull_request_template.md",
      "THIRD-PARTY-NOTICES.md",
      // fwmd-writing-systems.test.ts types in its note.
      "docs/walkthroughs/fwmd-writing-systems.md",
    ])
      expect(isDocument(p), p).toBe(false);
  });

  it("runs everything on main for a pin, the lock file, the Node version, .github and the plan itself", () => {
    for (const p of [
      "pangloss.pin.json",
      "fwmd.pin.json",
      "vern-sample.pin.json",
      "package-lock.json",
      ".nvmrc",
      ".github/workflows/ci.yml",
      ".github/picture-fonts.conf",
      "scripts/ci-plan.mjs",
    ])
      expect(runsEverything(p), p).toBe(true);
    expect(runsEverything("packages/vscode/src/extension.ts")).toBe(false);
  });
});

describe("a pull request", () => {
  it("runs only check when only documents changed since a commit that passed all six", async () => {
    const got = await pullRequest(github([runOf("a1")], { "a1...head": docs }).api);
    expect(got).toMatchObject({ mode: "check", exact: true, proofs: [{ sha: "a1" }] });
  });

  it("goes past a run that only ran check to the one that ran everything", async () => {
    const runs = [runOf("b2", ["check"]), runOf("a1")];
    const got = await pullRequest(github(runs, { "a1...head": docs, "b2...head": docs }).api);
    expect(got).toMatchObject({ mode: "check", proofs: [{ sha: "a1" }] });
  });

  const everything: [string, Run[], Record<string, Changes>][] = [
    ["code changed", [runOf("a1")], { "a1...head": { files: ["docs/a.md", "a.ts"] } }],
    ["a rebase or force push", [runOf("a1")], { "a1...head": { ...docs, status: "diverged" } }],
    ["only a check-only run behind it", [runOf("a1", ["check"])], { "a1...head": docs }],
    ["a job skipped", [runOf("a1", JOBS.slice(1))], { "a1...head": docs }],
    ["a run that tested a merge", [runOf("a1", JOBS, false)], { "a1...head": docs }],
    ["no earlier run", [], {}],
    ["only the head's own run", [runOf("head")], {}],
    ["a list of files cut off", [runOf("a1")], { "a1...head": { files: Array(300).fill("a.md") } }],
  ];
  it.each(everything)("runs everything: %s", async (_, runs, changes) => {
    expect((await pullRequest(github(runs, changes).api)).mode).toBe("full");
  });

  it("runs everything when a file was renamed from code", async () => {
    const { api } = github([runOf("a1")]);
    const renamed = async (path: string) =>
      path.includes("compare")
        ? { status: "ahead", files: [{ filename: "docs/a.md", previous_filename: "a.ts" }] }
        : api(path);
    expect((await pullRequest(renamed)).mode).toBe("full");
  });

  it("runs everything, unmarked, when the run tests more than the head commit", async () => {
    const got = await pullRequest(
      github([runOf("a1")], { "a1...head": docs }, ["merged", "own"]).api,
    );
    expect(got).toMatchObject({ mode: "full", exact: false });
  });

  it("runs everything for a fork", async () => {
    const got = await pullRequest(github([runOf("a1")], { "a1...head": docs }).api, "other/vern");
    expect(got.mode).toBe("full");
  });

  it.each([
    ["of a fork", { head_repository: { full_name: "other/vern" } }],
    ["that was cancelled", { conclusion: "cancelled" }],
    ["that failed", { conclusion: "failure" }],
    ["of another workflow", { path: ".github/workflows/release.yml" }],
    ["of a push", { event: "push" }],
  ])("takes no proof from a run %s", async (_, change) => {
    const bad = runOf("a1");
    Object.assign(bad.run, change);
    expect((await pullRequest(github([bad], { "a1...head": docs }).api)).mode).toBe("full");
  });
});

describe("a push to main", () => {
  const pushed = { "before...after": { files: ["packages/vscode/src/extension.ts"] } };

  it("runs nothing when a pull request run of this commit passed all six", async () => {
    const got = await pushMain(github([runOf("after")], pushed).api);
    expect(got).toMatchObject({ mode: "none", proofs: [{ sha: "after" }] });
    expect(summary(got)).toContain(`Skipped: ${JOBS.join(", ")}.`);
    expect(summary(got)).toContain(recorded.run.html_url);
  });

  it("follows a check-only run of this commit to the full run behind it", async () => {
    const runs = [runOf("after", ["check"]), runOf("a1")];
    const got = await pushMain(github(runs, { ...pushed, "a1...after": docs }).api);
    expect(got).toMatchObject({ mode: "none", proofs: [{ sha: "after" }, { sha: "a1" }] });
  });

  it.each(["pangloss.pin.json", "package-lock.json", ".nvmrc", ".github/workflows/release.yml"])(
    "runs everything when the push changes %s",
    async (file) => {
      const got = await pushMain(
        github([runOf("after")], { "before...after": { files: [file] } }).api,
      );
      expect(got).toMatchObject({ mode: "full", reason: `the push changes ${file}` });
    },
  );

  const everything: [string, Run[], Record<string, Changes>][] = [
    ["no run of this commit", [runOf("a1")], pushed],
    ["a run that skipped a job", [runOf("after", JOBS.slice(1))], pushed],
    ["a run that tested a merge", [runOf("after", JOBS, false)], pushed],
    ["a check-only run with nothing behind it", [runOf("after", ["check"])], pushed],
    [
      "main moved backwards",
      [runOf("after")],
      { "before...after": { status: "behind", files: [] } },
    ],
    ["no previous main to compare with", [runOf("after")], {}],
  ];
  it.each(everything)("runs everything: %s", async (_, runs, changes) => {
    expect((await pushMain(github(runs, changes).api)).mode).toBe("full");
  });

  it("runs everything after a force push", async () => {
    expect((await pushMain(github([runOf("after")], pushed).api, true)).mode).toBe("full");
  });
});

describe("in doubt", () => {
  it("runs everything when the API answers an error, or nothing sensible", async () => {
    const error = async () => {
      throw new Error("GET x answered 500");
    };
    const empty = async () => ({});
    for (const api of [error, empty])
      for (const got of [await pullRequest(api), await pushMain(api)])
        expect(got.mode).toBe("full");
  });

  it.each([
    ["a tag, which is how release.yml calls", "push", "refs/tags/v1.0.0"],
    ["release.yml's dry run", "workflow_dispatch", "refs/heads/main"],
    ["an unknown event", "schedule", "refs/heads/main"],
    ["a push to another branch", "push", "refs/heads/other"],
  ])("runs everything for %s, without asking the API", async (_, eventName, ref) => {
    const { api, asked } = github([runOf("after")]);
    const got = await plan({ api, repo: REPO, eventName, ref, sha: "after", event: {} });
    expect(got.mode).toBe("full");
    expect(asked).toEqual([]);
  });
});

describe("--remove-documents", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A repository with these files tracked. */
  function checkout(files: string[]) {
    const dir = mkdtempSync(join(tmpdir(), "vern-ci-plan-"));
    made.push(dir);
    for (const f of files) {
      mkdirSync(join(dir, dirname(f)), { recursive: true });
      writeFileSync(join(dir, f), "x");
    }
    execFileSync("git", ["-C", dir, "init", "-q"]);
    execFileSync("git", ["-C", dir, "add", "-A"]);
    return dir;
  }

  const runner = { CI: "true", GITHUB_ACTIONS: "true" };
  const documents = ["README.md", "docs/a b.md", "docs/images/a.png"];
  const others = [
    "a.mjs",
    "packages/vscode/README.md",
    "docs/walkthroughs/fwmd-writing-systems.md",
  ];

  it("deletes the tracked documents and nothing else", () => {
    const dir = checkout([...documents, ...others]);
    writeFileSync(join(dir, "untracked.md"), "x");
    expect(removeDocuments(dir, runner).sort()).toEqual([...documents].sort());
    for (const f of documents) expect(existsSync(join(dir, f)), f).toBe(false);
    for (const f of [...others, "untracked.md"]) expect(existsSync(join(dir, f)), f).toBe(true);
  });

  it.each([{}, { CI: "true" }, { GITHUB_ACTIONS: "true" }])(
    "deletes nothing off a CI runner: %j",
    (env) => {
      const dir = checkout(documents);
      expect(() => removeDocuments(dir, env)).toThrow("only in CI");
      for (const f of documents) expect(existsSync(join(dir, f)), f).toBe(true);
    },
  );

  it("does not follow a folder that became a link out of the checkout", () => {
    const dir = checkout(["docs/a.md"]);
    const outside = checkout(["a.md"]);
    rmSync(join(dir, "docs"), { recursive: true });
    symlinkSync(outside, join(dir, "docs"), "junction");
    expect(() => removeDocuments(dir, runner)).toThrow("not inside the checkout");
    expect(existsSync(join(outside, "a.md"))).toBe(true);
  });
});

describe("ci.yml", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const jobs = new Map(
    workflow
      .slice(workflow.indexOf("\njobs:\n"))
      .split(/\n {2}(?=[\w-]+:\n)/)
      .slice(1)
      .map((block) => [block.slice(0, block.indexOf(":")), block]),
  );

  it("keeps the six job names, and every job waits for the plan", () => {
    for (const name of JOBS) expect(jobs.has(name), name).toBe(true);
    // startup waits for it through package, and integration through needing both.
    for (const [name, block] of jobs)
      if (name !== "plan")
        expect(block, name).toMatch(name === "startup" ? /needs: package\n/ : /needs: .*plan/);
  });

  it("uploads no artifact that release.yml's `vsix-*` download would take (#672)", () => {
    expect(workflow).not.toMatch(/^\s+(name|pattern): vsix-/m);
  });

  it("removes the documents first in every job a documents-only change skips", () => {
    // The `integration` job has no checkout: its parts do the work.
    const skipped = [
      ...JOBS.filter((j) => j !== "check" && j !== "integration"),
      "integration-part",
    ];
    for (const name of skipped) {
      const steps =
        jobs
          .get(name)
          ?.split("\n    steps:\n")[1]
          ?.split(/^ {6}- /m) ?? [];
      expect(steps[1], name).toMatch(/^uses: actions\/checkout@/);
      expect(steps[2], name).toContain("run: node scripts/ci-plan.mjs --remove-documents\n");
    }
  });

  it("marks an exact run with the step later runs look for", () => {
    expect(jobs.get("plan")).toContain(`- name: ${EXACT_STEP}\n`);
  });
});
