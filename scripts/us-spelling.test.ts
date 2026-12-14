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

it("has no British spelling of recognize in any package source or test", () => {
  const bad: string[] = [];
  for (const pkg of readdirSync(join(root, "packages"))) {
    const dir = join(root, "packages", pkg);
    if (!statSync(dir).isDirectory()) continue;
    for (const f of sources(dir)) if (BRITISH.test(readFileSync(f, "utf8"))) bad.push(f);
  }
  expect(bad).toEqual([]);
});
