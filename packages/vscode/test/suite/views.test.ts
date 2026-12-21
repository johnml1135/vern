import * as assert from "node:assert";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

interface Manifest {
  contributes: {
    viewsContainers: { activitybar: { id: string }[] };
    views: Record<string, { id: string }[]>;
  };
}

suite("vern sidebar views (#135)", () => {
  test("the Vern container holds Search, Words, and the Root finder, and the editor panel is gone", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    await ext.activate();
    const manifest = ext.packageJSON as Manifest;
    assert.deepStrictEqual(
      manifest.contributes.viewsContainers.activitybar.map((c) => c.id),
      ["vern"],
    );
    assert.deepStrictEqual(
      manifest.contributes.views.vern?.map((v) => v.id),
      ["vern.searchView", "vern.words", "vern.rootFinder", "vern.buildWord"],
    );
    assert.strictEqual(manifest.contributes.views.explorer, undefined);

    // VS Code adds a `<view>.focus` command for each registered view: the providers are all there.
    const commands = await vscode.commands.getCommands(true);
    for (const id of ["vern.searchView", "vern.words", "vern.rootFinder", "vern.buildWord"])
      assert.ok(commands.includes(`${id}.focus`), `${id} is registered`);
    assert.ok(!commands.includes("vern.search.focus"), "no vern.search view remains");
    for (const c of [
      "vern.words.filter",
      "vern.words.refresh",
      "vern.words.open",
      "vern.words.reveal",
      "vern.words.addWord",
      "vern.words.ignoreWord",
      "vern.words.addRoot",
      "vern.words.editPolicyRule",
      "vern.words.fixScript",
      "vern.wordReport",
      "vern.vernacular.configure",
      "vern.buildWord",
    ])
      assert.ok(commands.includes(c), c);
  });

  test("an invalid Words regex is shown as an error in the view and never throws", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    await vscode.commands.executeCommand("vern.words.filter", { pattern: "(" });
    const view = api.wordsView();
    assert.strictEqual(view.status, "error");
    assert.ok(view.error && view.error.length > 0);
    await vscode.commands.executeCommand("vern.words.clearFilter");
  });
});
