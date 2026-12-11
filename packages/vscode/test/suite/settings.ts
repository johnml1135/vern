import * as assert from "node:assert";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

/**
 * Sets a `vern.*` setting and returns once the extension has handled the change. The extension resets its pool from
 * onDidChangeConfiguration, and that handler is asynchronous; a reset landing mid-test would stop the serves the test is
 * counting (issues #141, vscode flake). So this waits for the event, then for `settingsHandled()`, which resolves when the
 * handler has finished. The extension is activated first so its listener is registered before ours and has already
 * recorded its work when ours runs. No timers: a missing event fails through the test's own timeout.
 */
export async function setSetting(key: string, value: unknown): Promise<void> {
  const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
  assert.ok(ext, "extension is installed in the test host");
  const api = await ext.activate();
  const cfg = vscode.workspace.getConfiguration("vern");
  const before = cfg.get(key);
  let seen!: () => void;
  const event = new Promise<void>((resolve) => (seen = resolve));
  const sub = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration(`vern.${key}`)) seen();
  });
  try {
    await cfg.update(key, value, vscode.ConfigurationTarget.Global);
    // An event fires only when the effective value changes (clearing a key that is not stored changes nothing).
    if (vscode.workspace.getConfiguration("vern").get(key) !== before) await event;
    await api.settingsHandled();
  } finally {
    sub.dispose();
  }
}
