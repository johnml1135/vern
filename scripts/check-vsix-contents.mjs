// Fails when a file the extension needs at runtime is not inside the vsix.
// Usage: node scripts/check-vsix-contents.mjs <vsix>   (run after `npm run build` and fetch-pangloss)
// Why: .vscodeignore is an allowlist (`**` is ignored), so a new built folder or asset is dropped silently.
// The expected set is derived, not typed:
//   - every entry in packages/vscode/dist except source maps and test output (webview pages, pins, notices, bin, grammars);
//   - every file package.json points at (main, icon, walkthrough media, icons);
//   - the license, readme and changelog.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const vsix = process.argv[2];
if (!vsix) {
  console.error("usage: node scripts/check-vsix-contents.mjs <vsix>");
  process.exit(2);
}
const ext = resolve(dirname(fileURLToPath(import.meta.url)), "../packages/vscode");
const inVsix = new Set(
  execFileSync("unzip", ["-Z1", vsix], { encoding: "utf8" })
    .split("\n")
    .filter((l) => l.startsWith("extension/"))
    .map((l) => l.slice("extension/".length)),
);

// vsce renames these three on the way in.
const expected = new Set(["package.json", "LICENSE.txt", "readme.md", "changelog.md"]);
const walk = (dir) => {
  for (const e of readdirSync(join(ext, dir))) {
    const rel = `${dir}/${e}`;
    if (statSync(join(ext, rel)).isDirectory()) walk(rel);
    else if (!/\.map$/.test(e) && !rel.startsWith("dist/test")) expected.add(rel);
  }
};
walk("dist");

const pkg = JSON.parse(readFileSync(join(ext, "package.json"), "utf8"));
const refs = [];
const collect = (v) => {
  if (typeof v === "string") refs.push(v);
  else if (Array.isArray(v)) for (const x of v) collect(x);
  else if (v && typeof v === "object") for (const x of Object.values(v)) collect(x);
};
collect(pkg.main);
collect(pkg.icon);
collect(pkg.contributes);
for (const r of refs) {
  const p = r.replace(/^\.\//, "");
  if (/^[\w./-]+\.\w+$/.test(p) && existsSync(join(ext, p)) && statSync(join(ext, p)).isFile())
    expected.add(p);
}

const missing = [...expected].filter((f) => !inVsix.has(f)).sort();
console.log(
  `vsix has ${inVsix.size} files; ${expected.size} are expected from dist/ and package.json`,
);
if (missing.length) {
  console.error(
    `missing from the vsix (add them to packages/vscode/.vscodeignore):\n  ${missing.join("\n  ")}`,
  );
  process.exit(1);
}
// Installing vern installs FieldWorks Markdown (#573). A pack member can be removed; a dependency could not.
const built = JSON.parse(
  execFileSync("unzip", ["-p", vsix, "extension/package.json"], { encoding: "utf8" }),
);
if (!built.extensionPack?.includes("johnml1135.fwmd") || built.extensionDependencies) {
  console.error(
    "the vsix must name johnml1135.fwmd in extensionPack and have no extensionDependencies",
  );
  process.exit(1);
}
console.log("ok");
