// `npm run check:quick`, the gate before a push (#580): the generated-file checks, biome on the changed files, tsc -b and
// the tests the changes reach. CI runs `npm run check`, the full one. Whenever this cannot tell what changed, it runs
// that full one instead.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Slow text-reading tests, left out unless what they test changed. */
export const HEAVY_TESTS = [
  "packages/engine/test/extract-parts.test.ts",
  "packages/extract/test/blocks-equivalence.test.ts",
  "packages/extract/test/blocks-proof.test.ts",
  "packages/extract/test/blocks-review-fixes.test.ts",
  "packages/extract/test/offset-map.test.ts",
  "packages/extract/test/code-property.test.ts",
];

const HEAVY_SOURCES = [
  "packages/engine/src/words/extract.ts",
  "packages/engine/src/search/files.ts",
  // yieldToLoop, which both of those use to let the host go on.
  "packages/engine/src/internal/util.ts",
  ...HEAVY_TESTS,
];

/** These can change what any test does: dependencies, or how vitest runs. */
const reachesEverything = (file) => /(^|\/)(package-lock\.json|vitest\.config\.[^/]*)$/.test(file);

/** What to run for these changed files (paths from the repo root, deleted ones too). */
export function decide(changed) {
  // vitest reruns every test for these (forceRerunTriggers), so nothing may be excluded.
  const everything = changed.some(reachesEverything);
  const heavy =
    everything ||
    changed.some((f) => f.startsWith("packages/extract/") || HEAVY_SOURCES.includes(f));
  const lintAll = changed.some((f) => /(^|\/)(package-lock\.json|biome\.jsonc?)$/.test(f));
  return { everything, heavy, lintAll };
}

/** The files that differ from the merge base with origin/main: committed, uncommitted and untracked. */
export function changedFiles(git) {
  const base = git("merge-base", "origin/main", "HEAD").trim();
  if (!base) throw new Error("no merge base with origin/main");
  const list = (...args) =>
    git(...args)
      .split("\0")
      .filter(Boolean);
  const files = new Set([
    ...list("diff", "--name-only", "--no-renames", "-z", base),
    ...list("ls-files", "--others", "--exclude-standard", "-z"),
  ]);
  return { base, files: [...files] };
}

/** The commands to run, in order, and the one line that says what is left out. */
export function plan(git, exists) {
  try {
    const { base, files } = changedFiles(git);
    const { everything, heavy, lintAll } = decide(files);
    const lint = lintAll ? ["."] : files.filter(exists);
    const commands = [
      ["node", "scripts/gen-usfm-markers.mjs", "--check"],
      ["node", "scripts/gen-spell-dictionaries.mjs", "--check"],
      ...(lint.length ? [["npx", "biome", "ci", "--no-errors-on-unmatched", ...lint]] : []),
      ["npx", "tsc", "-b"],
      [
        ...["npx", "vitest", "run", "--changed", base],
        ...(heavy ? [] : HEAVY_TESTS.flatMap((t) => ["--exclude", t])),
      ],
    ];
    const since = `since origin/main (${base.slice(0, 8)})`;
    const left = heavy
      ? ""
      : `, and the ${HEAVY_TESTS.length} heavy text-reading tests (nothing they test changed)`;
    const note = everything
      ? `check:quick: left out no tests: the lock file or the vitest config changed ${since}.`
      : `check:quick: left out tests that no change ${since} reaches${left}; CI runs all.`;
    return { commands, note };
  } catch (e) {
    const why = String(e.message).split("\n")[0];
    return {
      commands: [["npm", "run", "check"]],
      note: `check:quick: left out nothing, running the full check: cannot tell what changed (${why}).`,
    };
  }
}

function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });
    if (r.status !== 0) throw new Error(r.stderr?.trim() || r.error?.message || "git failed");
    return r.stdout;
  };
  const { commands, note } = plan(git, (f) => existsSync(join(root, f)));
  console.log(note);
  for (const [command, ...args] of commands) {
    const r = spawnSync(command, args, {
      cwd: root,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
