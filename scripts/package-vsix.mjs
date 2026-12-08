// Packages one vsix into <repo>/out and fails loudly if it is missing or empty.
// Usage: node scripts/package-vsix.mjs <target> [version]
// Why a script: vsce does not create the --out directory, and a `mkdir -p out` run from
// packages/vscode made the wrong one (release dry run, issue #17).
import { spawnSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [target, version] = process.argv.slice(2);
if (!target) {
  console.error("usage: node scripts/package-vsix.mjs <target> [version]");
  process.exit(2);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(root, "out", `vern-${target}.vsix`);
mkdirSync(dirname(out), { recursive: true });

const args = [
  "vsce",
  "package",
  ...(version ? [version] : []),
  "--no-dependencies",
  "--target",
  target,
  "--out",
  out,
];
const r = spawnSync("npx", args, { cwd: resolve(root, "packages/vscode"), stdio: "inherit" });
if (r.status !== 0) process.exit(r.status ?? 1);

const size = statSync(out).size;
if (size === 0) {
  console.error(`${out} is empty`);
  process.exit(1);
}
console.log(`vsix: ${out} ${size} bytes (${(size / 1048576).toFixed(2)} MiB)`);
