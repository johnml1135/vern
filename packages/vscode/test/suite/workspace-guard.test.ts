import * as assert from "node:assert";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// #269: no test may change a file of the shared test workspace (a local run once deleted the tracked
// `.pangloss/pangloss.config.json`; a `git add -A` then committed the deletion). Hooks outside any `suite` belong to
// mocha's root suite, so this does not depend on the order the test files are loaded in (vscode-test-cli hands them
// over in reverse name order): the tree is hashed before the first test and compared after the last. It compares with
// the run's own start, not with git, so it needs no git, and a developer's uncommitted edit does not fail it.
const workspace = resolve(__dirname, "../../test/workspace");

/** Relative path -> sha256 of every file under `dir`, so an added, removed or changed file shows. */
function snapshot(dir: string, rel = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const path = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      for (const [k, v] of snapshot(dir, path)) out.set(k, v);
    } else {
      out.set(
        path,
        createHash("sha256")
          .update(readFileSync(join(dir, path)))
          .digest("hex"),
      );
    }
  }
  return out;
}

let before: Map<string, string> | undefined;

suiteSetup(() => {
  before = snapshot(workspace);
  assert.ok(before.size > 0, `no files under ${workspace}: the guard would guard nothing`);
});

suiteTeardown(() => {
  assert.ok(before, "the workspace was not snapshotted before the run");
  const after = snapshot(workspace);
  const changes = [
    ...[...before.keys()].filter((k) => !after.has(k)).map((k) => `deleted  ${k}`),
    ...[...after.keys()].filter((k) => !before?.has(k)).map((k) => `added    ${k}`),
    ...[...after]
      .filter(([k, v]) => before?.has(k) && before.get(k) !== v)
      .map(([k]) => `changed  ${k}`),
  ];
  assert.deepStrictEqual(
    changes,
    [],
    `the tests changed packages/vscode/test/workspace (#269):\n${changes.join("\n")}`,
  );
});
