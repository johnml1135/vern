import * as assert from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { fwdata, ID } from "./indonesian-fixture.ts";

// What the search host does around the engine, on the recorded Indonesian transcript replay (no `screen`, no
// binary): extractor problems in Problems, language sources, and a gloss nothing has. The real screen's
// answers are tested in search.test.ts (the `live` job).
const root = resolve(__dirname, "../../../..");
const fakePangloss = join(root, "packages/engine/src/fake-pangloss.ts");
const transcript = join(root, "packages/engine/test/fixtures/indonesian.transcript.jsonl");

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(cond(), `timed out waiting for ${what}`);
}

suite("vern search host without a screen", () => {
  test("extractor problems follow open editors, language sources resolve, and a missing gloss is an error", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();

    const dir = mkdtempSync(join(tmpdir(), "vern-search-host-"));
    mkdirSync(join(dir, "Indo"));
    const path = join(dir, "Indo", "Indo.fwdata");
    writeFileSync(path, fwdata);
    const bin = join(dir, "pangloss");
    writeFileSync(
      bin,
      `#!/bin/sh\n[ "$1" = "--describe" ] && exit 0\nexec node "${fakePangloss}" "${transcript}"\n`,
    );
    chmodSync(bin, 0o755);
    await vscode.workspace
      .getConfiguration("vern")
      .update("pangloss.path", bin, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand("vern.pickProject", { path });

    // Three malformed files are open in editors when the search reads the workspace.
    for (const n of ["edit", "close", "clear"]) {
      const u = (await vscode.workspace.findFiles(`notes/broken-${n}.xml`))[0];
      assert.ok(u);
      await vscode.window.showTextDocument(u, { preview: false });
    }
    // The replay has no `screen`, so the search itself ends in an error; the extractors ran before it.
    await vscode.commands.executeCommand("vern.searchMorphemes", {
      query: `entry:${ID.bacaEntry}`,
    });

    // Extractor problems: only for files open in an editor, from "vern extract",
    // as warnings or information. The unopened malformed file is not on the Problems panel (no
    // flood).
    const edit1 = (await vscode.workspace.findFiles("notes/broken-edit.xml"))[0];
    const close1 = (await vscode.workspace.findFiles("notes/broken-close.xml"))[0];
    const clear1 = (await vscode.workspace.findFiles("notes/broken-clear.xml"))[0];
    const unopened = (await vscode.workspace.findFiles("notes/broken-unopened.xml"))[0];
    assert.ok(edit1 && close1 && clear1 && unopened);
    for (const u of [edit1, close1, clear1]) {
      const found = vscode.languages.getDiagnostics(u);
      assert.ok(found.length > 0, `extractor diagnostics shown for ${u.path}`);
      assert.ok(found.every((d) => d.source === "vern extract"));
      assert.ok(
        found.every(
          (d) =>
            d.severity === vscode.DiagnosticSeverity.Warning ||
            d.severity === vscode.DiagnosticSeverity.Information,
        ),
      );
    }
    assert.strictEqual(vscode.languages.getDiagnostics(unopened).length, 0, "no flood");

    // An edit clears its file's problems.
    await vscode.window.showTextDocument(edit1);
    const fix = new vscode.WorkspaceEdit();
    fix.insert(edit1, new vscode.Position(0, 0), " ");
    await vscode.workspace.applyEdit(fix);
    await until(() => vscode.languages.getDiagnostics(edit1).length === 0, "edit to clear");
    await vscode.commands.executeCommand("workbench.action.files.revert");

    // Closing the file clears them too.
    await vscode.window.showTextDocument(close1);
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    await until(() => vscode.languages.getDiagnostics(close1).length === 0, "close to clear");

    // A gloss nothing has is an error the page can show, not an empty result.
    const nonesuch = await vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
      "vern.searchMorphemes",
      { query: "nonesuch" },
    );
    assert.strictEqual(nonesuch?.status, "error");
    assert.strictEqual(nonesuch.error?.code, "no_match");
    // Every search starts with an empty Problems collection, so what the first one showed is gone.
    assert.strictEqual(
      vscode.languages.getDiagnostics(clear1).length,
      0,
      "cleared by the next search",
    );

    // The one host function resolves the same sources for later features.
    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
    const none = { languages: undefined };
    assert.deepStrictEqual(
      await api.languages.resolve({ path: join(wsRoot, "other/x.txt"), text: "x" }, none),
      {
        languages: ["sw"],
        source: "folder",
      },
    );
    assert.deepStrictEqual(
      await api.languages.resolve({ path: join(wsRoot, "notes/x.txt"), text: "x" }, none),
      {
        languages: ["id"],
        source: "default",
      },
    );
    assert.deepStrictEqual(
      await api.languages.resolve(
        { path: join(wsRoot, "other/x.md"), text: "---\nlang: sw\n---\nx" },
        none,
      ),
      { languages: ["sw"], source: "file" },
    );
    assert.deepStrictEqual(
      await api.languages.resolve(
        { path: join(wsRoot, "other/x.md"), text: "x" },
        { languages: ["ar"] },
      ),
      { languages: ["ar"], source: "markup" },
    );
  });
});
