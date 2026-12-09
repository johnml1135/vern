import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

// Not a test: renders vern's real UI for the README (scripts/screenshots.mjs, the `screenshots` CI step). It runs
// only when VERN_SCREENSHOT_DIR is set, on the MIT conformance witness copy (VERN_TEST_FWDATA, made by
// scripts/witness-copy.mjs) and the real pinned PanGloss (PANGLOSS_BIN), under xvfb, and shoots the whole X screen
// with ImageMagick `import`. Nothing here is mocked: every pixel is what the extension drew from PanGloss's answers.
const outDir = process.env.VERN_SCREENSHOT_DIR;
const bin = process.env.PANGLOSS_BIN;
const path = process.env.VERN_TEST_FWDATA;
// The witness's root `ga` (the same id as search.test.ts).
const ROOT_GA = "949b5f1e-7bdb-4516-8559-fd35f7360972";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(cond: () => boolean, what: string, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond() && Date.now() < deadline) await sleep(100);
  assert.ok(cond(), `timed out waiting for ${what}`);
}

async function shoot(name: string): Promise<void> {
  await vscode.commands.executeCommand("notifications.clearAll");
  await sleep(1500);
  mkdirSync(outDir as string, { recursive: true });
  execFileSync("import", ["-window", "root", join(outDir as string, `${name}.png`)]);
}

const GUIDE = `---
fwmd: 1
analysis: "en"
vernacular: "qaa"
writingSystems:
  en:
    lang: "en"
    dir: "ltr"
  qaa:
    lang: "qaa"
    dir: "ltr"
---

# The root ga

## GA-1 Words with the root ga

### How it works

The root [ga]{.v} can take prefixes, as in [taga]{.v}. The block below asks PanGloss which words in the workspace use it. It runs when the preview is shown.

### Words that use ga

\`\`\`motif-query
id: ga-words
title: Words that use the root ga
run: motif query words --where 'morph(entry:${ROOT_GA})'
columns: form
\`\`\`
`;

suite("vern screenshots", () => {
  test("render the README screenshots", async function () {
    if (!outDir || !bin || !path) return this.skip();
    this.timeout(300_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();

    const cfg = vscode.workspace.getConfiguration();
    const g = vscode.ConfigurationTarget.Global;
    await cfg.update("vern.pangloss.path", bin, g);
    await cfg.update("workbench.colorTheme", "Default Light Modern", g);
    await cfg.update("workbench.startupEditor", "none", g);
    await cfg.update("editor.minimap.enabled", false, g);
    await cfg.update("editor.fontSize", 17, g);
    await cfg.update("window.zoomLevel", 0.5, g);
    await cfg.update("workbench.tips.enabled", false, g);
    await cfg.update("workbench.secondarySideBar.defaultVisibility", "hidden", g);
    await cfg.update("workbench.layoutControl.enabled", false, g);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    await vscode.commands.executeCommand("vern.pickProject", { path });

    // 1. Hover on a word: morphs, glosses, the entry.
    const notes = (await vscode.workspace.findFiles("notes/witness.txt"))[0];
    assert.ok(notes);
    const doc = await vscode.workspace.openTextDocument(notes);
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(0, 2, 0, 2);
    await sleep(1500);
    await vscode.commands.executeCommand("editor.action.showHover");
    await sleep(5000);
    await shoot("hover");

    // 2. The analysis panel for a word, beside the text.
    await vscode.commands.executeCommand("vern.showAnalysis", { word: "taga" });
    await sleep(5000);
    await shoot("analysis");

    // 3. Spell check: a squiggle on the word the grammar does not accept, and the Problems list.
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.window.showTextDocument(doc);
    await until(() => api.spellFindings(doc.uri).length > 0, "a spell finding for xqzvk");
    await sleep(1500);
    await vscode.commands.executeCommand("workbench.actions.view.problems");
    await sleep(2500);
    await shoot("spellcheck");
    // The quick fix menu on the squiggled word (its fixes are whatever PanGloss answered; at least "Ignore word").
    editor.selection = new vscode.Selection(0, 7, 0, 7);
    await vscode.commands.executeCommand("editor.action.quickFix");
    await sleep(2500);
    await shoot("quickfix");
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    // 4. Morpheme search: every word of the workspace that uses the root ga.
    await vscode.commands.executeCommand("vern.searchMorphemes", { query: `entry:${ROOT_GA}` });
    await sleep(6000);
    await shoot("search");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    // 5. The Guide preview with a live motif-query block.
    const dir = mkdtempSync(join(tmpdir(), "vern-shot-guide-"));
    const file = join(dir, "ga.fw.md");
    writeFileSync(file, GUIDE);
    const gdoc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    await vscode.window.showTextDocument(gdoc);
    await vscode.commands.executeCommand("vern.guide.openPreview");
    await until(
      () => api.guide.rpcCalls.includes("guide.queries"),
      "the preview to ask for queries",
    );
    await sleep(6000);
    await shoot("guide");
  });
});
