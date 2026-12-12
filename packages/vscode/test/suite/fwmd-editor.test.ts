import * as assert from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(cond(), `timed out waiting for ${what}`);
}

// Spike (#237): the custom editor's host side, driven without a browser: the webview's messages are delivered by hand.
suite("vern fwmd live editor (spike #237)", () => {
  test("opens with the document's text, applies a webview edit and sends an outside edit back", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const file = join(mkdtempSync(join(tmpdir(), "vern-fwmd-live-")), "g.fw.md");
    writeFileSync(file, "---\nfwmd: 1\n---\n\nfirst line\nsecond line\n");
    const uri = vscode.Uri.file(file);
    await vscode.commands.executeCommand("vscode.openWith", uri, "vern.fwmdLive");
    // The page says it is ready (until the editor has resolved there is no session to hear it); the host answers
    // with the document.
    await until(() => {
      void api.fwmdEditor.receive(uri, { type: "ready" });
      return api.fwmdEditor.posted().some((m) => m.type === "init");
    }, "the editor to answer ready");
    const init = api.fwmdEditor.posted().findLast((m) => m.type === "init");
    assert.ok(init && init.type === "init");
    assert.strictEqual(init.text, "---\nfwmd: 1\n---\n\nfirst line\nsecond line\n");
    const doc = await vscode.workspace.openTextDocument(uri);

    // An edit from the webview: insert "X" at the start of "first line" (offset 17), as a CodeMirror ChangeSet.
    await api.fwmdEditor.receive(uri, {
      type: "push",
      session: init.session,
      version: 0,
      updates: [{ clientID: "t", changes: [17, [1, "X"], 24] }],
    });
    assert.strictEqual(doc.lineAt(4).text, "Xfirst line");
    assert.strictEqual(api.fwmdEditor.resyncs(), 0);

    // An edit made elsewhere reaches the webview as an update, not a reset.
    const before = api.fwmdEditor.posted().length;
    const edit = new vscode.WorkspaceEdit();
    edit.insert(uri, new vscode.Position(5, 0), "Y");
    await vscode.workspace.applyEdit(edit);
    await until(
      () =>
        api.fwmdEditor
          .posted()
          .slice(before)
          .some((m) => m.type === "updates"),
      "the outside edit to be posted",
    );
    assert.strictEqual(api.fwmdEditor.authorityText(uri), doc.getText());
    assert.strictEqual(api.fwmdEditor.resyncs(), 0);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });
});
