import * as assert from "node:assert";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

// dist/test/pangloss-api.test.cjs -> repo root
const root = resolve(__dirname, "../../../..");
const pinTag = (
  JSON.parse(readFileSync(join(root, "pangloss.pin.json"), "utf8")) as { tag: string }
).tag;
// Set by the `live` CI job (and by hand): the real pinned binary.
const bin = process.env.PANGLOSS_BIN;

async function setPath(value: string | undefined): Promise<void> {
  await vscode.workspace
    .getConfiguration("vern")
    .update("pangloss.path", value, vscode.ConfigurationTarget.Global);
}

suite("vern extension API: getPanGloss", () => {
  teardown(() => setPath(undefined));

  test("the real pinned binary reports the version of the pin", async function () {
    if (!bin) return this.skip();
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();
    assert.strictEqual(api.apiVersion, 1);

    // Another suite may have left the setting at this binary; start from unset so setting it is a change.
    await setPath(undefined);
    await new Promise((r) => setTimeout(r, 500));
    let fired = 0;
    const sub = api.onDidChangePanGloss(() => fired++);
    await setPath(bin);
    const got = await api.getPanGloss();
    // The settings event can arrive just after the update's promise.
    const deadline = Date.now() + 5000;
    while (fired === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    sub.dispose();
    assert.strictEqual(got.path, bin);
    assert.strictEqual(got.source, "override");
    assert.strictEqual(got.version, pinTag.replace(/^v/, ""));
    assert.ok(fired >= 1, "changing vern.pangloss.path fires onDidChangePanGloss");
  });

  test("a script override is version-checked, and one that does not answer is rejected with a reason", async function () {
    if (process.platform === "win32") return this.skip(); // shell-script stand-ins
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const dir = mkdtempSync(join(tmpdir(), "vern-api-"));
    const good = join(dir, "pangloss-good");
    writeFileSync(good, '#!/bin/sh\necho "pangloss 7.8.9"\n');
    const bad = join(dir, "pangloss-bad");
    writeFileSync(bad, '#!/bin/sh\necho "not it"\n');
    chmodSync(good, 0o755);
    chmodSync(bad, 0o755);

    await setPath(good);
    assert.deepStrictEqual(await api.getPanGloss(), {
      path: good,
      version: "7.8.9",
      source: "override",
    });
    await setPath(bad);
    await assert.rejects(api.getPanGloss(), (e: Error & { reason?: string }) => {
      assert.strictEqual(e.reason, "version-unreadable");
      assert.ok(e.message.length > 0);
      return true;
    });
  });
});
