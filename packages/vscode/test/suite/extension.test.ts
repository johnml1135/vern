import * as assert from "node:assert";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

// dist/test/extension.test.cjs -> repo root
const root = resolve(__dirname, "../../../..");
const fakePangloss = join(root, "packages/engine/src/fake-pangloss.ts");
// FakePangloss reads the transcript from `--project`, so the transcript stands in for the project.
const transcript = join(root, "packages/engine/test/fixtures/indonesian.transcript.jsonl");

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(cond(), `timed out waiting for ${what}`);
}

suite("vern extension", () => {
  test("showAnalysis analyzes the word at the cursor through the engine and shows it", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();

    // `vern.pangloss.path` points at a script that runs FakePangloss as if it were `pangloss`.
    const bin = join(mkdtempSync(join(tmpdir(), "vern-it-")), "pangloss");
    writeFileSync(bin, `#!/bin/sh\nexec node "${fakePangloss}" "$@"\n`);
    chmodSync(bin, 0o755);
    await vscode.workspace
      .getConfiguration("vern")
      .update("pangloss.path", bin, vscode.ConfigurationTarget.Global);

    assert.strictEqual(
      await vscode.commands.executeCommand("vern.pickProject", { path: transcript }),
      transcript,
    );
    assert.strictEqual(api.getProject(), transcript);
    assert.strictEqual(api.engineState().kind, "idle", "the engine starts lazily");

    const doc = await vscode.workspace.openTextDocument({ content: "membaca waefrathi" });
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(0, 3, 0, 3);
    await vscode.commands.executeCommand("vern.showAnalysis");

    await until(
      () => api.rpcCalls.includes("analysis.current"),
      "the webview to ask for the analysis",
    );
    const first = api.lastAnalysis();
    assert.strictEqual(first?.word, "membaca");
    assert.strictEqual(first?.status, "ok");
    assert.deepStrictEqual(
      first?.analyses[0]?.morphs.map((m) => m.gloss),
      ["AV", "read"],
    );
    const state = api.engineState();
    assert.strictEqual(state.kind, "ready");

    // A second word reuses the engine.
    editor.selection = new vscode.Selection(0, 12, 0, 12);
    await vscode.commands.executeCommand("vern.showAnalysis");
    assert.strictEqual(api.lastAnalysis()?.word, "waefrathi");
    assert.strictEqual(api.lastAnalysis()?.status, "no-parse");
    console.log(`node ${process.versions.node}, vscode ${vscode.version}`);
  });
});
