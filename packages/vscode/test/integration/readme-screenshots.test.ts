import * as assert from "node:assert";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { takeScreenshot } from "../suite/screenshot.ts";
import { setSetting } from "../suite/settings.ts";

// Not a test: the README pictures. `npm run screenshots` (scripts/screenshots.mjs) sets VERN_README_SHOTS_DIR and runs
// only this suite, on the generated tam-sample workspace of the integration suite, with the pinned PanGloss. Every
// name below is in scripts/readme-shots.json, which scripts/readme-images.test.ts checks against the README.
const outDir = process.env.VERN_README_SHOTS_DIR;
const manifestPath = process.env.VERN_INTEGRATION_MANIFEST;
const bin = process.env.PANGLOSS_BIN;
const shotNames: string[] = JSON.parse(
  readFileSync(resolve(__dirname, "../../../../scripts/readme-shots.json"), "utf8"),
).shots.map((s: { name: string }) => s.name);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond() && Date.now() < deadline) await sleep(100);
  assert.ok(cond(), `timed out after ${ms / 1000} s waiting for ${what}`);
}

suite("README screenshots", () => {
  test("render every picture the README shows", async function () {
    if (!outDir || !manifestPath || !bin) return this.skip();
    this.timeout(900_000);
    const m = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      workspace: string;
      project: string;
      guide: string;
      story: { file: string };
      entries: { root: string };
    };
    const taken: string[] = [];
    const shoot = async (name: string, theme: "light" | "dark") => {
      assert.ok(shotNames.includes(name), `${name} is not in scripts/readme-shots.json`);
      await takeScreenshot(name, { dir: outDir, theme, settleMs: 3000 });
      taken.push(name);
    };
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();
    const cfg = vscode.workspace.getConfiguration();
    const g = vscode.ConfigurationTarget.Global;
    await cfg.update("workbench.startupEditor", "none", g);
    await cfg.update("workbench.tips.enabled", false, g);
    await cfg.update("editor.minimap.enabled", false, g);
    await cfg.update("editor.fontSize", 17, g);
    await cfg.update("workbench.secondarySideBar.defaultVisibility", "hidden", g);
    await cfg.update("workbench.layoutControl.enabled", false, g);
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    await setSetting("pangloss.path", bin);
    await vscode.commands.executeCommand("vern.pickProject", { path: m.project });
    assert.ok(api.getIndex(), "the sample project index is open");
    // The first-use "preparing PanGloss" progress is over before any picture.
    await api.getPanGloss();

    // The story: its second line has the one word the grammar does not accept.
    const doc = await vscode.workspace.openTextDocument(
      vscode.Uri.file(join(m.workspace, m.story.file)),
    );
    const editor = await vscode.window.showTextDocument(doc);
    await until(() => api.spellStatusText() === "$(check) Spell: on", "Spell: on", 120_000);

    // Hover on the first word, then the analysis panel beside the text.
    const at = new vscode.Position(0, 6);
    editor.selection = new vscode.Selection(at, at);
    await vscode.commands.executeCommand("editor.action.showHover");
    await shoot("hover", "light");
    await vscode.commands.executeCommand("vern.showAnalysis", { word: "சென்றான்" });
    await until(() => api.lastAnalysis()?.word === "சென்றான்", "the analysis panel", 60_000);
    await shoot("analysis", "light");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    // Spell check: the squiggle, the Problems list and the status item, light and dark.
    const spellEditor = await vscode.window.showTextDocument(doc);
    // The cursor on the empty last line: a word under it gets a highlight that comes and goes between runs.
    const end = new vscode.Position(doc.lineCount - 1, 0);
    spellEditor.selection = new vscode.Selection(end, end);
    await until(() => api.spellFindings(doc.uri).length > 0, "a spell finding", 60_000);
    await vscode.commands.executeCommand("workbench.actions.view.problems");
    await shoot("spellcheck", "light");
    await shoot("spellcheck-dark", "dark");
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    // Search in the Vern sidebar: the root செல், with the coverage headline.
    const state = await vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
      "vern.searchMorphemes",
      { query: `entry:${m.entries.root}` },
    );
    assert.strictEqual(state?.status, "done", JSON.stringify(state?.error));
    // Words: the workspace's wordforms as Unknown, Accepted, Other language or Ignored.
    await vscode.commands.executeCommand("vern.words.focus");
    await until(() => api.wordsView().status === "done", "the Words view", 300_000);
    await shoot("words", "light");

    // Search again with the other Vern views out of the way, so its results have the sidebar's whole height.
    const others = ["vern.words", "vern.rootFinder", "vern.guide"];
    for (const id of others) await vscode.commands.executeCommand(`${id}.removeView`);
    await vscode.commands.executeCommand("vern.searchView.focus");
    await shoot("search", "light");
    for (const id of others) await vscode.commands.executeCommand(`${id}.focus`);

    // The Guide preview of the sample's own Guide.
    const gdoc = await vscode.workspace.openTextDocument(
      vscode.Uri.file(join(m.workspace, m.guide)),
    );
    const gEditor = await vscode.window.showTextDocument(gdoc);
    await vscode.commands.executeCommand("vern.guide.openPreview");
    await until(() => api.guide.rpcCalls.includes("guide.current"), "the Guide preview", 60_000);
    // The preview follows the editor's scroll position, and that races with the first draw: pin both to the top so
    // two runs give the same picture.
    // Scroll down and back so the preview gets a fresh scroll message that ends at the top.
    gEditor.revealRange(new vscode.Range(40, 0, 40, 0), vscode.TextEditorRevealType.AtTop);
    await sleep(1500);
    gEditor.selection = new vscode.Selection(0, 0, 0, 0);
    gEditor.revealRange(new vscode.Range(0, 0, 0, 0), vscode.TextEditorRevealType.AtTop);
    await sleep(3000);
    await shoot("guide", "light");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    assert.deepStrictEqual(
      [...taken].sort(),
      [...shotNames].sort(),
      "every listed picture was taken",
    );
  });
});
