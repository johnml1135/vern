import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

// #269: no test may change a tracked file of the shared test workspace (a local run once deleted
// `.pangloss/pangloss.config.json` and a `git add -A` committed it). Mocha loads suite files in name order, so this
// `zz-` file runs after every other test of the run and fails it when the workspace differs from the checkout.
suite("vern test workspace", () => {
  test("is exactly as checked out after the other tests ran", function () {
    const workspace = resolve(__dirname, "../../test/workspace");
    let out: string;
    try {
      out = execFileSync("git", ["status", "--porcelain", "--", workspace], {
        encoding: "utf8",
      });
    } catch {
      return this.skip(); // not a git checkout (an unpacked source drop)
    }
    assert.strictEqual(out, "", `tests changed the test workspace:\n${out}`);
  });
});
