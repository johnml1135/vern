import * as assert from "node:assert";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

suite("vern onboarding commands", () => {
  test("the sample, project and cSpell commands are registered, and the cSpell one writes nothing unasked", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    await ext.activate();
    const all = await vscode.commands.getCommands(true);
    for (const id of ["vern.sample.download", "vern.pickProject", "vern.cspell.ignoreVernacular"]) {
      assert.ok(all.includes(id), `${id} is registered`);
    }
    // cSpell is not installed in the test host, and with no project open there is nothing to write either way.
    await vscode.commands.executeCommand("vern.cspell.ignoreVernacular");
    const set = vscode.workspace.getConfiguration("cSpell").inspect("ignoreRegExpList");
    assert.strictEqual(set?.workspaceValue, undefined);
  });
});
