import * as assert from "node:assert";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

const entryXml = (n: number) =>
  `<rt class="LexEntry" guid="e000000${n}-0000-0000-0000-000000000000"><HomographNumber val="0" /></rt>`;
const project = (entries: number) =>
  `<?xml version="1.0"?><languageproject>${Array.from({ length: entries }, (_, i) => entryXml(i + 1)).join("")}</languageproject>`;

suite("vern extension", () => {
  test("pickProject remembers the pick and showAnalysis reaches the webview", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();

    // A tmp "project"; the extension only lists and remembers its path.
    const dir = mkdtempSync(join(tmpdir(), "vern-it-"));
    mkdirSync(join(dir, "Demo"));
    const fwdata = join(dir, "Demo", "Demo.fwdata");
    writeFileSync(fwdata, project(1));
    assert.strictEqual(
      await vscode.commands.executeCommand("vern.pickProject", { path: fwdata }),
      fwdata,
    );
    assert.strictEqual(api.getProject(), fwdata);
    assert.strictEqual(api.getIndex()?.counts().entries, 1);
    assert.strictEqual(api.reloadPending, false);

    // FieldWorks re-saves: the extension asks, it does not reload by itself.
    writeFileSync(fwdata, project(2));
    utimesSync(fwdata, new Date(), new Date(Date.now() + 10_000));
    void api.checkForChanges(); // resolves only when the notification is answered
    const until = Date.now() + 5000;
    while (!api.reloadPending && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(api.reloadPending, true);
    assert.strictEqual(api.getIndex()?.counts().entries, 1);
    await vscode.commands.executeCommand("vern.reloadProject");
    assert.strictEqual(api.reloadPending, false);
    assert.strictEqual(api.getIndex()?.counts().entries, 2);

    await vscode.commands.executeCommand("vern.showAnalysis");
    const deadline = Date.now() + 15_000;
    while (!api.rpcCalls.includes("analysis.sample") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.deepStrictEqual([...api.rpcCalls], ["analysis.sample"]);
    console.log(`node ${process.versions.node}, vscode ${vscode.version}`);
  });
});
