import * as assert from "node:assert";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { UNSAVED_NOTICE } from "../../src/unsaved-notice.ts";
import { setSetting } from "./settings.ts";

// dist/test/extension.test.cjs -> repo root
const root = resolve(__dirname, "../../../..");
const fakePangloss = join(root, "packages/engine/src/fake-pangloss.ts");
const transcript = join(root, "packages/engine/test/fixtures/indonesian.transcript.jsonl");

const entryXml = (n: number) =>
  `<rt class="LexEntry" guid="e000000${n}-0000-0000-0000-000000000000"><HomographNumber val="0" /></rt>`;
const project = (entries: number) =>
  `<?xml version="1.0"?><languageproject>${Array.from({ length: entries }, (_, i) => entryXml(i + 1)).join("")}</languageproject>`;

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(cond(), `timed out waiting for ${what}`);
}

/** Process ids the wrapper logged, in start order (it `exec`s the fake, so the id is the serve's). */
function pids(pidLog: string): number[] {
  if (!existsSync(pidLog)) return [];
  return readFileSync(pidLog, "utf8").split("\n").filter(Boolean).map(Number);
}

/** True while the process exists (signal 0 delivers nothing); an exited child that was reaped is gone. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The `--project` values the wrapper was started with, in order. */
function projectArgs(argsLog: string): string[] {
  if (!existsSync(argsLog)) return [];
  return readFileSync(argsLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" ")[line.split(" ").indexOf("--project") + 1] ?? "");
}

suite("vern extension", () => {
  test("a picked project is copied and indexed, the engine serves the copy, and a reload restarts it", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();

    // A tmp "project" the extension copies; `vern.pangloss.path` is a script that runs FakePangloss
    // on the transcript as if it were `pangloss`, ignoring `--project` but logging it.
    const dir = mkdtempSync(join(tmpdir(), "vern-it-"));
    mkdirSync(join(dir, "Demo"));
    const fwdata = join(dir, "Demo", "Demo.fwdata");
    writeFileSync(fwdata, project(1));
    const argsLog = join(dir, "args.log");
    const pidLog = join(dir, "pids.log");
    const bin = join(dir, "pangloss");
    writeFileSync(
      bin,
      `#!/bin/sh\n[ "$1" = "--describe" ] && exit 0\necho "$@" >> "${argsLog}"\necho $$ >> "${pidLog}"\nexec node "${fakePangloss}" "${transcript}"\n`,
    );
    chmodSync(bin, 0o755);
    try {
      await setSetting("pangloss.path", bin);

      assert.strictEqual(
        await vscode.commands.executeCommand("vern.pickProject", { path: fwdata }),
        fwdata,
      );
      assert.strictEqual(api.getProject(), fwdata);
      assert.strictEqual(api.getIndex()?.entryIds().length, 1);
      assert.strictEqual(api.reloadPending, false);
      assert.strictEqual(api.engineState().kind, "idle", "the engine starts lazily");

      const doc = await vscode.workspace.openTextDocument({ content: "membaca waefrathi" });
      const editor = await vscode.window.showTextDocument(doc);
      editor.selection = new vscode.Selection(0, 3, 0, 3);
      // Two quick commands share one engine.
      await Promise.all([
        vscode.commands.executeCommand("vern.showAnalysis"),
        vscode.commands.executeCommand("vern.showAnalysis"),
      ]);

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
      assert.strictEqual(api.engineState().kind, "ready");

      // L17: the engine serves the cached copy, never the source.
      const started = projectArgs(argsLog);
      assert.strictEqual(started.length, 1, "one engine process for two commands");
      const cachedBefore = started[0] as string;
      assert.notStrictEqual(cachedBefore, fwdata);
      assert.notStrictEqual(dirname(cachedBefore), dirname(fwdata));
      assert.strictEqual(basename(cachedBefore), "Demo.fwdata");
      assert.ok(existsSync(cachedBefore), "the cached copy exists");

      // A second word reuses the engine.
      // By argument: the panel opened beside may have moved the active editor on a slow host.
      await vscode.commands.executeCommand("vern.showAnalysis", { word: "waefrathi" });
      assert.strictEqual(api.lastAnalysis()?.word, "waefrathi");
      assert.strictEqual(api.lastAnalysis()?.status, "no-parse");
      assert.strictEqual(projectArgs(argsLog).length, 1);

      // FieldWorks re-saves: the extension asks, it does not reload by itself.
      writeFileSync(fwdata, project(2));
      utimesSync(fwdata, new Date(), new Date(Date.now() + 10_000));
      void api.checkForChanges(); // resolves only when the notification is answered
      await until(() => api.reloadPending, "the reload prompt");
      assert.strictEqual(api.getIndex()?.entryIds().length, 1);
      assert.strictEqual(api.engineState().kind, "ready", "the old engine runs until reload");
      const oldServe = pids(pidLog)[0] as number;
      assert.ok(alive(oldServe), "the serve on the old copy is running before the reload");
      await vscode.commands.executeCommand("vern.reloadProject");
      assert.strictEqual(api.reloadPending, false);
      assert.strictEqual(api.getIndex()?.entryIds().length, 2);
      // The reload command returns when the old copy's serve is gone, not some time after: no wait, no timer. (The
      // engine state of the open project cannot say so: it follows the new copy, which the Words view starts on its own.)
      assert.strictEqual(alive(oldServe), false, "the serve on the old copy has exited");
      assert.ok(
        api.loadedProjects().every((l) => l.project !== cachedBefore),
        "the old copy is no longer loaded",
      );

      // The next analysis restarts it on the new copy.
      await vscode.commands.executeCommand("vern.showAnalysis", { word: "membaca" });
      const after = projectArgs(argsLog);
      assert.strictEqual(after.length, 2);
      assert.notStrictEqual(after[1], cachedBefore);
      assert.notStrictEqual(after[1], fwdata);
      assert.ok(existsSync(after[1] as string));
    } catch (e) {
      console.log(
        `--- Vern output ---\n${api.outputTrace().join("\n")}\n--- args.log ---\n${existsSync(argsLog) ? readFileSync(argsLog, "utf8") : ""}`,
      );
      throw e;
    }
    console.log(`node ${process.versions.node}, vscode ${vscode.version}`);
  });

  test("picking and reloading a project tell the user FieldWorks may hold unsaved edits", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    await ext.activate();
    const dir = mkdtempSync(join(tmpdir(), "vern-notice-"));
    mkdirSync(join(dir, "Demo"));
    const fwdata = join(dir, "Demo", "Demo.fwdata");
    writeFileSync(fwdata, project(1));
    const bin = join(dir, "pangloss");
    writeFileSync(
      bin,
      `#!/bin/sh\n[ "$1" = "--describe" ] && exit 0\nexec node "${fakePangloss}" "${transcript}"\n`,
    );
    chmodSync(bin, 0o755);
    await setSetting("pangloss.path", bin);

    // No call-through: a real notification would wait for an answer. Filter, since other prompts use it too.
    const original = vscode.window.showInformationMessage;
    const seen: string[] = [];
    (vscode.window as { showInformationMessage: unknown }).showInformationMessage = (
      message: string,
    ) => {
      seen.push(message);
      return Promise.resolve(undefined);
    };
    try {
      await vscode.commands.executeCommand("vern.pickProject", { path: fwdata });
      assert.ok(seen.includes(UNSAVED_NOTICE), "pick shows the notice");
      seen.length = 0;
      await vscode.commands.executeCommand("vern.reloadProject");
      assert.ok(seen.includes(UNSAVED_NOTICE), "reload shows the notice");
    } finally {
      (vscode.window as { showInformationMessage: unknown }).showInformationMessage = original;
    }
  });
});
