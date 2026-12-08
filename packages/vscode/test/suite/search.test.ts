import * as assert from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { fwdata, ID } from "./indonesian-fixture.ts";

const root = resolve(__dirname, "../../../..");
const fakePangloss = join(root, "packages/engine/src/fake-pangloss.ts");
const fakeScreen = join(root, "packages/engine/test/fixtures/search/fake-screen.ts");
const transcript = join(root, "packages/engine/test/fixtures/indonesian.transcript.jsonl");
const screenFixture = join(root, "packages/engine/test/fixtures/search/screen-indonesian.json");

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(cond(), `timed out waiting for ${what}`);
}

suite("vern morpheme search", () => {
  test("a gloss search over the workspace files confirms membaca and the page asks for its state over RPC", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();

    // A COPY of a project. The stand-in binary serves from the recorded transcript, and answers
    // `screen` from the recorded screen rows (the grammar argument becomes the fixture).
    const dir = mkdtempSync(join(tmpdir(), "vern-search-"));
    mkdirSync(join(dir, "Indo"));
    const path = join(dir, "Indo", "Indo.fwdata");
    writeFileSync(path, fwdata);
    const bin = join(dir, "pangloss");
    writeFileSync(
      bin,
      `#!/bin/sh
if [ "$1" = screen ]; then
  words="$3"; shift 3
  exec node "${fakeScreen}" screen "${screenFixture}" "$words" "$@"
fi
exec node "${fakePangloss}" "${transcript}" "$@"
`,
    );
    chmodSync(bin, 0o755);
    await vscode.workspace
      .getConfiguration("vern")
      .update("pangloss.path", bin, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand("vern.pickProject", { path });

    // "read" is the gloss of baca; the workspace holds test/workspace/notes/indonesian.txt.
    const state = await vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
      "vern.searchMorphemes",
      { query: "read" },
    );
    assert.strictEqual(state?.status, "done", JSON.stringify(state?.error));
    assert.deepStrictEqual(state.outcome?.resolved, [{ token: "read", kind: "gloss", entries: 1 }]);
    const membaca = state.outcome?.hits.find((h) => h.wordform === "membaca");
    assert.strictEqual(membaca?.answer, "confirmed");
    assert.strictEqual(membaca?.analyses[0]?.morphs[1]?.entryId, ID.bacaEntry);
    assert.deepStrictEqual(
      membaca?.occurrences.map((o) => [o.path.endsWith("indonesian.txt"), o.line, o.column]),
      [[true, 0, 0]],
    );
    assert.strictEqual(state.outcome?.counts.no, 1, "xqzvk cannot use it");

    await until(() => api.rpcCalls.includes("search.current"), "the page to ask for its state");
    assert.strictEqual(api.searchState().status, "done");

    // A gloss nothing has is an error the page can show, not an empty result.
    const none = await vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
      "vern.searchMorphemes",
      { query: "nonesuch" },
    );
    assert.strictEqual(none?.status, "error");
    assert.strictEqual(none.error?.code, "no_match");
  });
});
