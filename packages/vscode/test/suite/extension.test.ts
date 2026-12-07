import * as assert from "node:assert";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

suite("vern extension", () => {
  test("pickProject remembers the pick and showAnalysis reaches the webview", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();

    // A tmp "project"; the extension only lists and remembers its path.
    const dir = mkdtempSync(join(tmpdir(), "vern-it-"));
    mkdirSync(join(dir, "Demo"));
    const fwdata = join(dir, "Demo", "Demo.fwdata");
    writeFileSync(fwdata, "");
    assert.strictEqual(
      await vscode.commands.executeCommand("vern.pickProject", { path: fwdata }),
      fwdata,
    );
    assert.strictEqual(api.getProject(), fwdata);

    await vscode.commands.executeCommand("vern.showAnalysis");
    const deadline = Date.now() + 15_000;
    while (!api.rpcCalls.includes("analysis.sample") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.deepStrictEqual([...api.rpcCalls], ["analysis.sample"]);
    console.log(`node ${process.versions.node}, vscode ${vscode.version}`);
  });
});
