import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

// Not a test: the pictures of docs/walkthroughs/open-a-guide.md. Runs only when VERN_WALKTHROUGH_DIR is set, under a
// virtual display (never DISPLAY=:0), on the public fixtures only: the small Guide export and the Guide fixture
// project. VERN_WALKTHROUGH_PREFIX names the files; VERN_WALKTHROUGH_THEME is "Default Light Modern" or
// "Default Dark Modern". It uses nothing added after the export fix, so the same file also shoots the "before".
const outDir = process.env.VERN_WALKTHROUGH_DIR;
const prefix = process.env.VERN_WALKTHROUGH_PREFIX ?? "shot";
const theme = process.env.VERN_WALKTHROUGH_THEME ?? "Default Light Modern";
const root = resolve(__dirname, "../../../..");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function shoot(name: string): Promise<void> {
  await vscode.commands.executeCommand("notifications.clearAll");
  await sleep(1500);
  mkdirSync(outDir as string, { recursive: true });
  execFileSync("import", ["-window", "root", join(outDir as string, `${prefix}-${name}.png`)]);
}

suite("vern walkthrough pictures", () => {
  test("open a Guide export", async function () {
    if (!outDir) return this.skip();
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const cfg = vscode.workspace.getConfiguration();
    const g = vscode.ConfigurationTarget.Global;
    await cfg.update("workbench.colorTheme", theme, g);
    await cfg.update("workbench.startupEditor", "none", g);
    await cfg.update("editor.minimap.enabled", false, g);
    await cfg.update("editor.fontSize", 15, g);
    await cfg.update("workbench.tips.enabled", false, g);
    await cfg.update("workbench.secondarySideBar.defaultVisibility", "hidden", g);
    await cfg.update("workbench.layoutControl.enabled", false, g);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    await vscode.commands.executeCommand("workbench.action.closeSidebar");

    const dir = mkdtempSync(join(tmpdir(), "vern-walkthrough-"));
    mkdirSync(join(dir, "Demo"));
    const fwdata = join(dir, "Demo", "Demo.fwdata");
    cpSync(join(root, "packages/fieldworks/test/fixtures/guide/Guide.fwdata.xml"), fwdata);
    await vscode.commands.executeCommand("vern.pickProject", { path: fwdata });

    const file = join(dir, "guide-export.fw.md");
    writeFileSync(
      file,
      readFileSync(join(root, "packages/fwmd/test/guides/export-small.fw.md"), "utf8"),
    );
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    await vscode.window.showTextDocument(doc);
    await sleep(4000);
    await vscode.commands.executeCommand("workbench.actions.view.problems");
    await sleep(2500);
    await shoot("editor");
    await vscode.commands.executeCommand("workbench.action.closePanel");

    await vscode.commands.executeCommand("vern.guide.openPreview");
    for (let i = 0; i < 100 && !api.guide.rpcCalls.includes("guide.current"); i++) await sleep(100);
    await sleep(4000);
    await shoot("preview");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });
});
