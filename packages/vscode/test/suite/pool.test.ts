import * as assert from "node:assert";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

// dist/test/pool.test.cjs -> repo root
const root = resolve(__dirname, "../../../..");
const fakePangloss = join(root, "packages/engine/src/fake-pangloss.ts");
const transcript = join(root, "packages/engine/test/fixtures/indonesian.transcript.jsonl");

const entry = `<rt class="LexEntry" guid="e0000001-0000-0000-0000-000000000000"><HomographNumber val="0" /></rt>`;
const fwdata = `<?xml version="1.0"?><languageproject>${entry}</languageproject>`;

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(cond(), `timed out waiting for ${what}`);
}

/**
 * Sets a `vern.*` setting and returns once the extension has seen the change. The extension resets its pool from
 * onDidChangeConfiguration, which can be delivered after `update` resolves; a reset landing mid-test would stop
 * the serves the test is counting (issue #141). Listeners run in registration order, so ours runs after the extension's.
 */
async function setSetting(key: string, value: unknown): Promise<void> {
  const cfg = vscode.workspace.getConfiguration("vern");
  const before = cfg.get(key);
  let seen = false;
  const sub = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration(`vern.${key}`)) seen = true;
  });
  try {
    await cfg.update(key, value, vscode.ConfigurationTarget.Global);
    // An event fires only when the effective value changes (clearing a key that is not stored changes nothing).
    const changed = vscode.workspace.getConfiguration("vern").get(key) !== before;
    if (changed) await until(() => seen, `the extension to see vern.${key} change`);
  } finally {
    sub.dispose();
  }
}

const names = (api: VernApi) => api.loadedProjects().map((l) => basename(l.project, ".fwdata"));

suite("vern engine pool", () => {
  test("two projects stay loaded side by side and the limit evicts the least recently used", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();

    const dir = mkdtempSync(join(tmpdir(), "vern-pool-"));
    const argsLog = join(dir, "args.log");
    const bin = join(dir, "pangloss");
    writeFileSync(
      bin,
      `#!/bin/sh\n[ "$1" = "--describe" ] && exit 0\necho "$@" >> "${argsLog}"\nexec node "${fakePangloss}" "${transcript}"\n`,
    );
    chmodSync(bin, 0o755);
    const projectPath = (name: string) => {
      mkdirSync(join(dir, name));
      const p = join(dir, name, `${name}.fwdata`);
      writeFileSync(p, fwdata);
      return p;
    };
    const alpha = projectPath("Alpha");
    const beta = projectPath("Beta");
    // Only these two projects are counted: a project an earlier suite left open (Demo, Indo) may start its own serve
    // on this binary after the pool is reset, which is the product doing what it should (CI trace, #158).
    const starts = () =>
      existsSync(argsLog)
        ? readFileSync(argsLog, "utf8")
            .split("\n")
            .filter((l) => /\/(Alpha|Beta)\.fwdata\b/.test(l)).length
        : 0;
    await setSetting("pangloss.path", bin);
    await setSetting("engine.maxResident", 2);

    try {
      const analyze = async (path: string) => {
        await vscode.commands.executeCommand("vern.pickProject", { path });
        await vscode.commands.executeCommand("vern.showAnalysis", { word: "membaca" });
      };

      await analyze(alpha);
      await analyze(beta);
      assert.deepStrictEqual(names(api).sort(), ["Alpha", "Beta"], "both projects stay loaded");
      assert.strictEqual(starts(), 2, "one serve per project");
      assert.ok(api.loadedProjects().every((l) => l.state.kind === "ready"));
      assert.match(api.statusText(), /Alpha ready.*Beta ready/);

      // Going back to the first project reuses its serve.
      await analyze(alpha);
      assert.strictEqual(starts(), 2, "no restart when returning to a loaded project");

      // A limit of 1 rebuilds the pool; the second project then evicts the first.
      await setSetting("engine.maxResident", 1);
      await until(() => api.loadedProjects().length === 0, "the pool to be rebuilt");
      await analyze(alpha);
      await analyze(beta);
      assert.deepStrictEqual(names(api), ["Beta"], "the least recently used project was stopped");
    } catch (e) {
      console.log(
        `--- Vern output ---\n${api.outputTrace().join("\n")}\n--- args.log ---\n${existsSync(argsLog) ? readFileSync(argsLog, "utf8") : ""}`,
      );
      throw e;
    } finally {
      // Cleanup must not throw over the original failure.
      for (const key of ["pangloss.path", "engine.maxResident"])
        await setSetting(key, undefined).catch(() => undefined);
    }
  });
});
