// The `plan` job of ci.yml (#581): which of the seven jobs must run. A job is skipped only when the same code has
// already passed it; docs/testing.md says how to read the result. Any doubt runs everything: an API error, an answer
// that does not look as expected, an unknown event, or a failure of this script (the jobs then see no `mode`).
// Node only: it runs before `npm ci`. Branch names and other text from the event never reach a shell.
// `--remove-documents` is the first step of every job a documents-only change skips: see removeDocuments.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The job ids of ci.yml that a run may skip. */
export const JOBS = ["check", "package", "vscode", "startup", "integration", "e2e", "live"];

/**
 * A step of the plan job that runs only when the run's checkout has the same files as the commit it is filed under.
 * A pull_request run tests the merge with the base branch: without this step its result says nothing about the commit.
 */
export const EXACT_STEP = "this run tests the head commit's own files";

/** What the compare API returns at most; a longer list is cut off. */
const MAX_FILES = 300;
/** How many earlier runs of a branch are looked at before giving up. */
const MAX_CANDIDATES = 10;

/**
 * Pictures and documents that no job but `check` reads. Everything under packages/ and apps/ can be in the vsix or be
 * a test's fixture (vsce rejects a bad README), the build copies THIRD-PARTY-NOTICES.md into the vsix, and the
 * integration suite types in the note of the FieldWorks Markdown walkthrough (fwmd-writing-systems.test.ts).
 */
export const isDocument = (path) =>
  /\.(md|png|svg)$/.test(path) &&
  !/^(packages|apps|\.github)\/|^THIRD-PARTY-NOTICES\.md$|^docs\/walkthroughs\/fwmd-writing-systems\.md$/.test(
    path,
  );

/** A push to main that touches one of these runs everything: it changes what the jobs run with. */
export const runsEverything = (path) =>
  /(^|\/)([^/]*\.pin\.json|package-lock\.json|\.nvmrc)$|^\.github\/|^scripts\/ci-plan\.mjs$/.test(
    path,
  );

/** The paths that differ between two commits, or a throw when the answer may be incomplete. */
async function compare(api, repo, base, head) {
  const answer = await api(`repos/${repo}/compare/${base}...${head}`);
  const { status, files } = answer;
  if (typeof status !== "string" || !Array.isArray(files) || files.length >= MAX_FILES)
    throw new Error(`cannot list what changed between ${base} and ${head}`);
  return {
    status,
    paths: files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)),
  };
}

/** Successful pull_request runs of ci.yml whose head is in this repository (never a fork's). */
async function runs(api, repo, query) {
  const search = new URLSearchParams({
    event: "pull_request",
    status: "success",
    per_page: "50",
    ...query,
  });
  const answer = await api(`repos/${repo}/actions/workflows/ci.yml/runs?${search}`);
  return answer.workflow_runs.filter(
    (r) =>
      r.event === "pull_request" &&
      r.status === "completed" &&
      r.conclusion === "success" &&
      r.head_repository?.full_name === repo &&
      r.path?.startsWith(".github/workflows/ci.yml"),
  );
}

/** What a run really did: "full" (all seven passed), "check" (only check ran) or undefined (proves nothing). */
async function proves(api, repo, run) {
  const { jobs } = await api(
    `repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
  );
  const exact = jobs
    .find((j) => j.name === "plan")
    ?.steps?.some((s) => s.name === EXACT_STEP && s.conclusion === "success");
  if (!exact) return undefined;
  const conclusion = (name) => jobs.find((j) => j.name === name)?.conclusion;
  if (JOBS.every((name) => conclusion(name) === "success")) return "full";
  const rest = JOBS.filter((name) => name !== "check");
  if (conclusion("check") === "success" && rest.every((name) => conclusion(name) === "skipped"))
    return "check";
  return undefined;
}

/** An earlier commit of `branch` where all seven passed and only documents changed from it to `sha`. */
async function fullRunBefore(api, repo, branch, sha) {
  let looked = 0;
  for (const run of await runs(api, repo, { branch })) {
    if (run.head_sha === sha) continue;
    if (++looked > MAX_CANDIDATES) break;
    if ((await proves(api, repo, run)) !== "full") continue;
    const since = await compare(api, repo, run.head_sha, sha);
    // "ahead": the run's commit is an ancestor. Anything else is a rebase or a force push.
    if (since.status === "ahead" && since.paths.every(isDocument)) return run;
  }
  return undefined;
}

const full = (reason) => ({ mode: "full", reason, proofs: [] });

async function planPullRequest({ api, repo, event, exact }) {
  const head = event.pull_request.head;
  if (head.repo?.full_name !== repo) return full("the pull request comes from another repository");
  if (!exact) return full("this branch does not contain all of its base branch");
  const run = await fullRunBefore(api, repo, head.ref, head.sha);
  if (!run)
    return full("no earlier commit passed all seven jobs with only documents changed since");
  return {
    mode: "check",
    reason: `only documents changed since ${run.head_sha}, which passed all seven jobs`,
    proofs: [{ sha: run.head_sha, url: run.html_url }],
  };
}

async function planMain({ api, repo, event }) {
  const { before, after, forced } = event;
  if (forced) return full("main was force-pushed");
  const pushed = await compare(api, repo, before, after);
  if (pushed.status !== "ahead") return full("main did not move forward from its previous commit");
  const changed = pushed.paths.find(runsEverything);
  if (changed) return full(`the push changes ${changed}`);
  for (const run of await runs(api, repo, { head_sha: after })) {
    if (run.head_sha !== after) continue;
    const did = await proves(api, repo, run);
    if (did === "full")
      return {
        mode: "none",
        reason: "this commit already passed all seven jobs",
        proofs: [{ sha: after, url: run.html_url }],
      };
    if (did !== "check") continue;
    const earlier = await fullRunBefore(api, repo, run.head_branch, after);
    if (earlier)
      return {
        mode: "none",
        reason: `this commit passed check, and only documents changed since ${earlier.head_sha}, which passed all seven jobs`,
        proofs: [
          { sha: after, url: run.html_url },
          { sha: earlier.head_sha, url: earlier.html_url },
        ],
      };
  }
  return full("no pull request run of this commit proves it");
}

/** Whether the checked-out commit has the same files as the commit the run is filed under. */
async function testsOwnFiles({ api, repo, event, sha }) {
  const tree = async (commit) => (await api(`repos/${repo}/git/commits/${commit}`)).tree.sha;
  const [tested, head] = await Promise.all([tree(sha), tree(event.pull_request.head.sha)]);
  return typeof tested === "string" && tested === head;
}

/**
 * `mode`: "full" runs all seven jobs, "check" only `check`, "none" nothing. `exact` sets EXACT_STEP.
 * `api(path)` answers a GET of the GitHub REST API and throws on any error.
 */
export async function plan({ api, repo, eventName, event, ref, sha }) {
  let exact = false;
  try {
    if (eventName === "pull_request") {
      exact = await testsOwnFiles({ api, repo, event, sha });
      return { ...(await planPullRequest({ api, repo, event, exact })), exact };
    }
    // release.yml calls this workflow on a tag (also a push event) or by hand: always everything.
    if (eventName === "push" && ref === "refs/heads/main")
      return { ...(await planMain({ api, repo, event })), exact };
    return { ...full(`a ${eventName} on ${ref} always runs everything`), exact };
  } catch (e) {
    return { ...full(`in doubt: ${String(e.message).split("\n")[0]}`), exact };
  }
}

/** The job summary, in plain words. */
export function summary({ mode, reason, proofs }) {
  const skipped = mode === "full" ? [] : JOBS.filter((j) => mode === "none" || j !== "check");
  const lines = [
    "### What this run does",
    "",
    skipped.length
      ? `Skipped: ${skipped.join(", ")}. Reason: ${reason}.`
      : `All seven jobs run. Reason: ${reason}.`,
  ];
  if (proofs.length) {
    lines.push("", "Proof:", ...proofs.map((p) => `- ${p.sha}: ${p.url}`));
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Deletes the tracked documents from the checkout at `root`, so that a job which reads one fails in the very run that
 * would later prove a documents-only change. Only on a GitHub runner: elsewhere it throws and deletes nothing.
 * Returns the paths deleted.
 */
export function removeDocuments(root, env) {
  if (env.CI !== "true" || env.GITHUB_ACTIONS !== "true")
    throw new Error("--remove-documents deletes files from the checkout: it runs only in CI");
  const top = realpathSync(root);
  // safe.directory: in a container job the checkout belongs to another user than the one the step runs as.
  const args = ["-c", `safe.directory=${top}`, "-C", top, "ls-files", "-z"];
  const tracked = execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 26 });
  const documents = tracked.split("\0").filter((path) => path && isDocument(path));
  for (const path of documents) {
    const file = resolve(top, path);
    if (!existsSync(dirname(file))) continue;
    // A folder that is a link must not lead the deletion out of the checkout.
    if (!`${realpathSync(dirname(file))}${sep}`.startsWith(`${top}${sep}`))
      throw new Error(`${path} is not inside the checkout`);
    // Not recursive: a link is removed, never what it points at.
    rmSync(file, { force: true });
  }
  return documents;
}

async function main() {
  const { env } = process;
  if (process.argv[2] === "--remove-documents") {
    const removed = removeDocuments(join(dirname(fileURLToPath(import.meta.url)), ".."), env);
    console.log(`removed ${removed.length} documents from the checkout:\n${removed.join("\n")}`);
    return;
  }
  const api = async (path) => {
    const response = await fetch(`${env.GITHUB_API_URL}/${path}`, {
      headers: {
        authorization: `Bearer ${env.GH_TOKEN}`,
        accept: "application/vnd.github+json",
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`GET ${path} answered ${response.status}`);
    return response.json();
  };
  const result = await plan({
    api,
    repo: env.GITHUB_REPOSITORY,
    eventName: env.GITHUB_EVENT_NAME,
    event: JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")),
    ref: env.GITHUB_REF,
    sha: env.GITHUB_SHA,
  });
  const text = summary(result);
  console.log(text);
  appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  appendFileSync(env.GITHUB_OUTPUT, `mode=${result.mode}\nexact=${result.exact}\n`);
}

// Real paths: through a symlink the two differ, and doing nothing would exit 0.
const real = (path) => (path && existsSync(path) ? realpathSync(path) : "");
if (real(process.argv[1]) === real(fileURLToPath(import.meta.url))) await main();
