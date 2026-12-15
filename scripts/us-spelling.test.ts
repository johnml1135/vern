import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

// The extension speaks US English ("recognized", as VS Code and the diagnostic do); the British spelling must not come back.
const BRITISH = new RegExp(["recog", "nis"].join(""), "i");
const root = resolve(import.meta.dirname, "..");

function* sources(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (["node_modules", "dist", ".tsc", ".vscode-test", "test-results"].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* sources(p);
    else if (/\.(ts|tsx)$/.test(name)) yield p;
  }
}

// Prose is held to the same rule: the docs and every README, here and in the packages.
function* prose(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (["node_modules", "dist", ".tsc", ".vscode-test", "test-results", ".git"].includes(name))
      continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* prose(p);
    else if (/\.md$/.test(name)) yield p;
  }
}

it("has no British spelling of recognize in the docs or any README", () => {
  const files = [...prose(join(root, "docs"))];
  for (const f of readdirSync(root)) if (/^README.*\.md$/.test(f)) files.push(join(root, f));
  for (const pkg of readdirSync(join(root, "packages")))
    if (statSync(join(root, "packages", pkg)).isDirectory())
      for (const f of prose(join(root, "packages", pkg)))
        if (/(^|\/)README[^/]*\.md$/.test(f)) files.push(f);
  for (const f of readdirSync(join(root, "apps"), { recursive: true, encoding: "utf8" }))
    if (/(^|\/)README[^/]*\.md$/.test(f) && !f.includes("node_modules"))
      files.push(join(root, "apps", f));
  expect(files.length).toBeGreaterThan(10);
  expect(files.filter((f) => BRITISH.test(readFileSync(f, "utf8")))).toEqual([]);
});

it("has no British spelling of recognize in any package source or test", () => {
  const bad: string[] = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    const dir = join(root, "packages", pkg);
    if (!statSync(dir).isDirectory()) continue;
    for (const f of sources(dir)) if (BRITISH.test(readFileSync(f, "utf8"))) bad.push(f);
  }
  expect(bad).toEqual([]);
});
