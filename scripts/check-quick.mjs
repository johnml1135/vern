// `npm run check:quick`, the gate before a push (#580): the generated-file checks, biome on the changed files, tsc -b and
// the tests the changes reach. CI runs `npm run check`, the full one. Whenever this cannot tell what changed, it runs
// that full one instead.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Slow text-reading tests, left out unless what they test changed. */
export const HEAVY_TESTS = [
  "packages/engine/test/extract-parts.test.ts",
  "packages/extract/test/blocks-equivalence.test.ts",
  "packages/extract/test/blocks-proof.test.ts",
  "packages/extract/test/blocks-review-fixes.test.ts",
  "packages/extract/test/offset-map.test.ts",
  "packages/extract/test/code-property.test.ts",
];

/**
 * `--changed` follows imports only. These tests also read, bundle or spawn files, so a change under `when` brings them in.
 * Together they cost about 70 CPU-seconds, too much to run every time.
 */
export const READERS = [
  // Reads the docs, the READMEs and every source file for their spelling.
  { when: /^(docs|packages|scripts)\/|^[^/]*\.md$/, tests: ["scripts/us-spelling.test.ts"] },
  { when: /^biome\.json$/, tests: ["scripts/biome-config.test.ts"] },
  {
    when: /(^|\/)README\.md$|^docs\/images\/|readme-shot|readme-screenshots/,
    tests: ["scripts/readme-images.test.ts"],
  },
  {
    when: /^fwmd\.pin\.json$|^scripts\/(fetch-fwmd|vendor-fwmd-runs)\.mjs$/,
    tests: ["scripts/fetch-fwmd.test.ts", "packages/extract/test/fwmd-vendor.test.ts"],
  },
  {
    // Loads the extract sources and the vendored parser in a child process.
    when: /^packages\/extract\/(src|vendor)\/|^packages\/extract\/test\/block-helpers\.ts$/,
    tests: ["packages/extract/test/fwmd-loop.test.ts"],
  },
  {
    // Starts processes that load the helper.
    when: /^scripts\/test-tmp\.mjs$/,
    tests: ["scripts/test-tmp.test.ts"],
  },
  {
    when: /^\.stile\//,
    tests: ["scripts/link-modules.test.ts"],
  },
  {
    // Reads the workflow for its job names.
    when: /^\.github\/workflows\/ci\.yml$|^scripts\/ci-plan\.mjs$/,
    tests: ["scripts/ci-plan.test.ts"],
  },
  {
    // Spawns the checker script.
    when: /^scripts\/check-marketplace\.mjs$/,
    tests: ["scripts/check-marketplace.test.ts"],
  },
  // A new or changed test file may read files: the table's own test looks.
  { when: /\.test\.tsx?$/, tests: ["scripts/check-quick.test.ts"] },
  {
    // Read the manifest, sources as text, or the pins.
    when: /^packages\/vscode\/(src\/|media\/|package\.json$)|\.pin\.json$/,
    tests: [
      "packages/vscode/src/document-selector.test.ts",
      "packages/vscode/src/features/interlinear.test.ts",
      "packages/vscode/src/package-views.test.ts",
      "packages/vscode/src/pangloss-resolve.test.ts",
      "packages/vscode/src/sample-grammar.test.ts",
      "packages/vscode/src/vernacular-style.test.ts",
    ],
  },
  {
    // Bundle the sources with esbuild.
    when: /^packages\/[^/]+\/(src\/|webview\/|vendor\/|package\.json$|tsconfig[^/]*$|[^/]*\.m[jt]s$)|^(package|tsconfig[^/]*)\.json$/,
    tests: [
      "packages/vscode/src/blocks-bundle.test.ts",
      "packages/vscode/src/code-extractors.test.ts",
      "packages/vscode/src/json-bundle.test.ts",
      "packages/vscode/src/webview-bundles.test.ts",
    ],
  },
  {
    // Read transcripts and goldens, or spawn the fake server.
    when: /^packages\/engine\/(src\/fake-|test\/(fixtures|golden)\/)|^pangloss\.pin\.json$/,
    tests: [
      "packages/engine/test/cancel.test.ts",
      "packages/engine/test/classify-op.test.ts",
      "packages/engine/test/config.test.ts",
      "packages/engine/test/generate.test.ts",
      "packages/engine/test/keyboard/keyboard-cost-table.test.ts",
      "packages/engine/test/language-sources.test.ts",
      "packages/engine/test/lexicon-entry.test.ts",
      "packages/engine/test/lexicon-op.test.ts",
      "packages/engine/test/lexicon-search.test.ts",
      "packages/engine/test/min-version.test.ts",
      "packages/engine/test/pool.test.ts",
      "packages/engine/test/roots.test.ts",
      "packages/engine/test/screen.test.ts",
      "packages/engine/test/search.test.ts",
      "packages/engine/test/segment.test.ts",
      "packages/engine/test/serve-client.test.ts",
      "packages/engine/test/serve-engine.test.ts",
      "packages/engine/test/spell.test.ts",
      "packages/engine/test/spelling-overlay.test.ts",
      "packages/engine/test/staged-suggest.test.ts",
      "packages/engine/test/templates.test.ts",
      "packages/engine/test/text-policy-op.test.ts",
      "packages/engine/test/transcript.test.ts",
      "packages/engine/test/v053-client.test.ts",
      "packages/engine/test/v054-client.test.ts",
      "packages/engine/test/v055-document-stats.test.ts",
      "packages/engine/test/word-lists-op.test.ts",
      "packages/engine/test/word-report.test.ts",
      "packages/engine/test/workspace-search.test.ts",
    ],
  },
  {
    when: /^packages\/fieldworks\/test\/(fixtures\/|golden\/|helpers\.ts$)/,
    tests: [
      "packages/engine/test/roots.test.ts",
      "packages/fieldworks/test/cache.test.ts",
      "packages/fieldworks/test/fwdata-reader.test.ts",
      "packages/fieldworks/test/ldml.test.ts",
      "packages/fieldworks/test/morph-lookup.test.ts",
      "packages/fieldworks/test/project-index.test.ts",
    ],
  },
  {
    when: /^packages\/extract\/test\/fixtures\//,
    tests: ["packages/extract/test/extract.test.ts"],
  },
];

const HEAVY_SOURCES = [
  "packages/engine/src/words/extract.ts",
  "packages/engine/src/search/files.ts",
  // yieldToLoop, which both of those use to let the host go on.
  "packages/engine/src/internal/util.ts",
  "scripts/vitest-global-setup.mjs",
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

/** A change here needs no test to have run. */
const isProse = (file) => file.startsWith("docs/") || /\.(md|png|jpe?g|gif|svg)$/.test(file);

/** The commands to run, in order, and the one line that says what is left out. `list` names the tests vitest picks. */
export function plan(git, exists, list) {
  try {
    const { base, files } = changedFiles(git);
    const { everything, heavy, lintAll } = decide(files);
    const lint = lintAll ? ["."] : files.filter(exists);
    const readers = everything
      ? []
      : [
          ...new Set(
            READERS.filter((r) => files.some((f) => r.when.test(f))).flatMap((r) => r.tests),
          ),
        ];
    const exclude = [...readers, ...(heavy ? [] : HEAVY_TESTS)];
    const commands = [
      ["node", "scripts/gen-spell-dictionaries.mjs", "--check"],
      ...(lint.length ? [["npx", "biome", "ci", "--no-errors-on-unmatched", ...lint]] : []),
      ["npx", "tsc", "-b"],
      ...(readers.length ? [["npx", "vitest", "run", ...readers]] : []),
      ["npx", "vitest", "run", "--changed", base, ...exclude.flatMap((t) => ["--exclude", t])],
    ];
    const since = `since origin/main (${base.slice(0, 8)})`;
    const left = heavy
      ? ""
      : `, and the ${HEAVY_TESTS.length} heavy text-reading tests (nothing they test changed)`;
    let note = everything
      ? `check:quick: left out no tests: the lock file or the vitest config changed ${since}.`
      : `check:quick: left out biome on unchanged files, tests that no change ${since} reaches${left}; CI runs all.`;
    if (!everything && !readers.length && files.some((f) => !isProse(f)) && !list(base).trim())
      note = `check:quick: left out every test: the changes ${since} reach none; CI runs all.`;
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
  const list = (base) => {
    const args = ["vitest", "list", "--filesOnly", "--changed", base];
    const r = spawnSync("npx", args, {
      cwd: root,
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    if (r.status !== 0) throw new Error("vitest list failed");
    return r.stdout;
  };
  const { commands, note } = plan(git, (f) => existsSync(join(root, f)), list);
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

// Real paths: through a symlink the two differ, and doing nothing would exit 0.
const real = (path) => (path && existsSync(path) ? realpathSync(path) : "");
if (real(process.argv[1]) === real(fileURLToPath(import.meta.url))) main();
