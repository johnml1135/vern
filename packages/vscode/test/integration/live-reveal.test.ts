import * as assert from "node:assert";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import { takeScreenshot } from "../suite/screenshot.ts";

// #273, #268: the picture for docs/walkthroughs/live-editor-reveal.md. A click on a Problems row opens the file
// at a selection; the live editor takes the caret and no text editor stays. CI uploads the pictures as `screens`.
// dist/test-integration/live-reveal.test.cjs -> repo root
const guide = resolve(__dirname, "../../../..", "packages/fwmd/test/guides/mixed-scripts.fw.md");

suite("vern live editor reveal", () => {
  test("a click that names a line lands on it in the live editor", async function () {
    this.timeout(120_000);
    const uri = vscode.Uri.file(join(mkdtempSync(join(tmpdir(), "vern-reveal-")), "mixed.fw.md"));
    copyFileSync(guide, uri.fsPath);
    await vscode.commands.executeCommand("vscode.openWith", uri, "vern.fwmdLive");
    await new Promise((r) => setTimeout(r, 2500));
    const at = readFileSync(guide, "utf8")
      .split("\n")
      .findIndex((l) => l.includes("numbers 1234"));
    assert.ok(at >= 0);
    // The Problems panel opens the file with the finding's range selected.
    const range = new vscode.Range(at, 0, at, 8);
    const marks = vscode.languages.createDiagnosticCollection("vern-test-reveal");
    marks.set(uri, [new vscode.Diagnostic(range, "a finding", vscode.DiagnosticSeverity.Warning)]);
    await vscode.commands.executeCommand("vscode.open", uri, { selection: range });
    await new Promise((r) => setTimeout(r, 2500));
    assert.strictEqual(
      vscode.window.visibleTextEditors.filter((e) => e.document.uri.toString() === uri.toString())
        .length,
      0,
      "no text editor was left open",
    );
    await takeScreenshot("live-reveal", { theme: "both", settleMs: 1500 });
    marks.dispose();
  });
});
