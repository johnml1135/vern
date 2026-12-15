import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { ensureTamSample } from "../fixtures/tam-sample.ts";
import { type FixtureEntry, writeZip } from "../fixtures/zip-fixture.ts";
import { setSetting } from "./settings.ts";

// Not a test: the pictures of docs/walkthroughs/open-project-or-backup.md, taken from the real extension on the
// public tam sample (vern-sample.pin.json). Runs only when VERN_WALKTHROUGH_DIR is set, under a virtual display
// (never DISPLAY=:0); shoots the whole X screen with ImageMagick `import`. No private data is involved.
const outDir = process.env.VERN_WALKTHROUGH_DIR;
const bin = process.env.PANGLOSS_BIN;
const theme = process.env.VERN_THEME === "dark" ? "dark" : "light";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function shoot(name: string): Promise<void> {
  mkdirSync(outDir as string, { recursive: true });
  execFileSync("import", ["-window", "root", join(outDir as string, `${name}-${theme}.png`)]);
}

suite("vern backup pictures", () => {
  test("the picker, a refused backup and the unpacking progress on the tam sample", async function () {
    if (!outDir || !bin) return this.skip();
    this.timeout(300_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const cfg = vscode.workspace.getConfiguration();
    const g = vscode.ConfigurationTarget.Global;
    await setSetting("pangloss.path", bin);
    await cfg.update(
      "workbench.colorTheme",
      theme === "dark" ? "Default Dark Modern" : "Default Light Modern",
      g,
    );
    await cfg.update("workbench.startupEditor", "none", g);
    await cfg.update("editor.minimap.enabled", false, g);
    await cfg.update("workbench.tips.enabled", false, g);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("workbench.action.closeSidebar");

    // The sample is installed where "Download sample grammar" puts it, so the picker lists it too.
    const sample = await ensureTamSample(join(api.globalStorage, "samples"));
    const projectDir = dirname(sample.project);
    const entries: FixtureEntry[] = [
      { name: "tam.fwdata", data: readFileSync(sample.project) },
      { name: "WritingSystemStore/" },
    ];
    const keep = mkdtempSync(join(tmpdir(), "vern-fwbackup-pic-"));
    const backup = writeZip(join(keep, "tam 2026-12-14 1200.fwbackup"), entries);
    assert.ok(projectDir);
    await vscode.commands.executeCommand("vern.pickProject", { backup });
    await vscode.commands.executeCommand("notifications.clearAll");

    await vscode.commands.executeCommand("vern.pickProject", { path: sample.project });
    await vscode.commands.executeCommand("notifications.clearAll");
    // 1. The picker with the two new rows and a "from backup" row.
    const picking = vscode.commands.executeCommand("vern.pickProject");
    await sleep(2500);
    await shoot("picker");
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await picking;

    // 2. A backup with no project file.
    const none = writeZip(join(keep, "notes 2026-12-14.fwbackup"), [{ name: "a.txt", data: "x" }]);
    await vscode.commands.executeCommand("notifications.clearAll");
    await vscode.commands.executeCommand("vern.pickProject", { backup: none });
    await sleep(2000);
    // The toast shows one line; the notification list can be expanded to the whole message.
    await vscode.commands.executeCommand("notifications.showList");
    await sleep(500);
    await vscode.commands.executeCommand("notification.expand");
    await sleep(1000);
    await shoot("refused");
    await vscode.commands.executeCommand("notifications.clearAll");

    // 3. A large backup (about 300 MB of padding) shows progress and a Cancel button while it unpacks.
    const pad = Buffer.alloc(10 * 1024 * 1024, 5);
    const big: FixtureEntry[] = [
      { name: "tam.fwdata", data: readFileSync(sample.project) },
      ...Array.from({ length: 30 }, (_, i) => ({ name: `LinkedFiles/pad${i}.bin`, data: pad })),
    ];
    const large = writeZip(join(keep, "tam big 2026-12-14 1300.fwbackup"), big);
    const unpacking = vscode.commands.executeCommand("vern.pickProject", { backup: large });
    await sleep(900);
    await shoot("progress");
    await unpacking;
    await vscode.commands.executeCommand("notifications.clearAll");

    // 4. "Vern: Remove Unpacked Backups...": each copy with its size and last use; the open one is kept.
    const removing = vscode.commands.executeCommand("vern.removeBackups");
    await sleep(2500);
    await shoot("remove");
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await removing;
  });
});
