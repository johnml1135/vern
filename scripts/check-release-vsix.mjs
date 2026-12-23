// Verifies a directory of release vsix files against pangloss.pin.json before they are published.
// Usage: node scripts/check-release-vsix.mjs <dir> <version>
// For every platform key in the pin there must be <dir>/vern-<key>.vsix whose manifest says that
// TargetPlatform and <version>, and which holds the PanGloss binary, its notices and vern's notices.
// The bundled PanGloss binary and the two notices files are re-hashed against the pin, so an asset
// swapped after the build is refused. Fails loudly (exit 1) listing everything wrong; prints the platform keys on success.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const [dir, version] = process.argv.slice(2);
if (!dir || !version) {
  console.error("usage: node scripts/check-release-vsix.mjs <dir> <version>");
  process.exit(2);
}
const pin = JSON.parse(readFileSync("pangloss.pin.json", "utf8"));
const problems = [];
for (const [key, asset] of Object.entries(pin.assets)) {
  const file = join(dir, `vern-${key}.vsix`);
  if (!existsSync(file) || statSync(file).size === 0) {
    problems.push(`${file} is missing or empty (pangloss.pin.json lists ${key})`);
    continue;
  }
  const unzip = (...args) => execFileSync("unzip", args, { encoding: "utf8", maxBuffer: 1 << 28 });
  const names = unzip("-Z1", file).split("\n");
  const manifest = unzip("-p", file, "extension.vsixmanifest");
  const target = /TargetPlatform="([^"]+)"/.exec(manifest)?.[1];
  const ver = /<Identity[^>]*\sVersion="([^"]+)"/.exec(manifest)?.[1];
  if (target !== key) problems.push(`${file}: TargetPlatform is ${target}, expected ${key}`);
  if (ver !== version) problems.push(`${file}: version is ${ver}, expected ${version}`);
  // Installing vern installs FieldWorks Markdown (#573). A pack member can be removed; a dependency could not.
  const built = JSON.parse(unzip("-p", file, "extension/package.json"));
  if (!built.extensionPack?.includes("johnml1135.fwmd") || built.extensionDependencies)
    problems.push(
      `${file}: johnml1135.fwmd is not in extensionPack, or it has extensionDependencies`,
    );
  const hashOf = (name) =>
    createHash("sha256")
      .update(execFileSync("unzip", ["-p", file, name], { maxBuffer: 1 << 28 }))
      .digest("hex");
  const pinned = [
    [`extension/dist/bin/${asset.name}`, asset.sha256],
    ...Object.entries(pin.notices ?? {}).map(([n, v]) => [
      `extension/dist/pangloss-notices/${n}`,
      v.sha256,
    ]),
  ];
  for (const [name, want] of pinned) {
    if (!names.includes(name)) continue; // reported as missing below
    const got = hashOf(name);
    if (got !== want)
      problems.push(`${file}: ${name} sha256 ${got}, pangloss.pin.json expects ${want}`);
  }
  for (const want of [
    `extension/dist/bin/${asset.name}`,
    "extension/dist/pangloss-notices/LICENSE",
    "extension/dist/pangloss-notices/THIRD_PARTY_NOTICES.md",
    "extension/dist/THIRD-PARTY-NOTICES.md",
    "extension/LICENSE.txt",
    "extension/readme.md",
    "extension/changelog.md",
  ]) {
    if (!names.includes(want)) problems.push(`${file}: missing ${want}`);
  }
}
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`ok: ${Object.keys(pin.assets).join(" ")} @ ${version}`);
