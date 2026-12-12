import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { bigGuide } from "./guide-fixture.ts";
import { setSetting } from "./settings.ts";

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
vernacular: "en"
writingSystems:
  en:
    lang: "en"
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
    await setSetting("pangloss.path", bin);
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
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    await vscode.commands.executeCommand("vern.pickProject", { path });

    // 1. Hover on a word: morphs, glosses, the entry.
    // Only real witness words: taga and ga parse, tada and da are rejected by the grammar. The file is outside the workspace so the search and git views stay as they are.
    const notesPath = join(mkdtempSync(join(tmpdir(), "vern-shot-words-")), "words.txt");
    writeFileSync(notesPath, "taga ga\ntada da\n");
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(notesPath));
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(0, 2, 0, 2);
    await sleep(1500);
    await vscode.commands.executeCommand("editor.action.showHover");
    await sleep(5000);
    await shoot("hover");
    // Closing the editor is what dismisses the hover.
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.window.showTextDocument(doc);

    // 2. The analysis panel for a word, beside the text.
    await vscode.commands.executeCommand("vern.showAnalysis", { word: "taga" });
    await sleep(5000);
    await shoot("analysis");

    // 3. Spell check: a squiggle on the word the grammar does not accept, and the Problems list.
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.window.showTextDocument(doc);
    await until(() => api.spellFindings(doc.uri).length > 0, "a spell finding for tada");
    await sleep(1500);
    await vscode.commands.executeCommand("workbench.actions.view.problems");
    await sleep(2500);
    await shoot("spellcheck");
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    // 4. Morpheme search: every word of the workspace that uses the root ga.
    await vscode.commands.executeCommand("vern.searchMorphemes", { query: `entry:${ROOT_GA}` });
    await sleep(6000);
    await shoot("search");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    rmSync(notesPath);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    // Closing the document does not clear its spell notes at once; turning the checker off does.
    await cfg.update("vern.spell.enabled", false, g);
    // Which Information diagnostics are still held (they feed the status bar count); logged so the shot's crop is understood.
    const held = () =>
      vscode.languages
        .getDiagnostics()
        .flatMap(([uri, ds]) =>
          ds
            .filter((d) => d.severity === vscode.DiagnosticSeverity.Information)
            .map((d) => `${uri.path.split("/").pop()}: ${d.message}`),
        );
    for (let i = 0; i < 100 && held().length > 0; i++) await sleep(100);
    console.log(`Information diagnostics before the Guide shot: ${JSON.stringify(held())}`);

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
    console.log(`Information diagnostics at the Guide shot: ${JSON.stringify(held())}`);
    await shoot("guide");
  });
});

suite("vern screenshots: working in a Guide", () => {
  test("render the README screenshots of working in a Guide", async function () {
    if (!outDir || !bin || !path) return this.skip();
    this.timeout(300_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();
    const cfg = vscode.workspace.getConfiguration();
    const g = vscode.ConfigurationTarget.Global;
    await setSetting("pangloss.path", bin);
    await setSetting("spell.enabled", false);
    await cfg.update(
      "workbench.colorTheme",
      process.env.VERN_SCREENSHOT_THEME ?? "Default Light Modern",
      g,
    );
    await cfg.update("workbench.startupEditor", "none", g);
    await cfg.update("editor.minimap.enabled", false, g);
    await cfg.update("editor.fontSize", 15, g);
    await cfg.update("workbench.tips.enabled", false, g);
    await cfg.update("editor.stickyScroll.enabled", false, g);
    await cfg.update("workbench.secondarySideBar.defaultVisibility", "hidden", g);
    await cfg.update("workbench.layoutControl.enabled", false, g);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("vern.pickProject", { path });

    // A made-up Guide of real size (public by construction); its queries ask for the witness's root ga.
    const big = bigGuide(ROOT_GA, "en");
    const dir = mkdtempSync(join(tmpdir(), "vern-shot-bigguide-"));
    const file = join(dir, "grammar-guide.fw.md");
    writeFileSync(file, big.text);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const editor = await vscode.window.showTextDocument(doc);
    const lineOf = (needle: string, from = 0) => {
      const lines = doc.getText().split("\n");
      for (let i = from; i < lines.length; i++) if (lines[i]?.startsWith(needle)) return i;
      throw new Error(`no line starts with ${needle}`);
    };
    const reveal = async (line: number) => {
      editor.selection = new vscode.Selection(line, 0, line, 0);
      editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.InCenter);
      await sleep(1200);
    };

    // 1. Outline and breadcrumbs, the cursor in a heading of the third section.
    const section = lineOf("## GDR-3 ");
    const decisions = lineOf("### Decisions", section);
    // The file tree is hidden so the Outline has the whole side bar.
    await vscode.commands.executeCommand("workbench.view.explorer");
    for (const id of [
      "workbench.explorer.fileView.toggleVisibility",
      "workbench.actions.treeView.workbench.explorer.fileView.toggleVisibility",
    ])
      if ((await vscode.commands.getCommands(true)).includes(id))
        await vscode.commands.executeCommand(id);
    await vscode.commands.executeCommand("outline.focus");
    await reveal(decisions);
    await sleep(2500);
    await shoot("guide-outline");

    // 2. Folding: everything inside a part is folded to its heading line, so the Guide reads as a table of contents.
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    await reveal(0);
    await vscode.commands.executeCommand("editor.foldLevel2");
    await sleep(1500);
    await shoot("guide-folds");
    await vscode.commands.executeCommand("editor.unfoldAll");

    // 3. Before Run checks: the lens, and Problems saying what has not run and why.
    const firstQuery = lineOf("```motif-query");
    await vscode.commands.executeCommand("workbench.actions.view.problems");
    await reveal(firstQuery);
    await sleep(3000);
    await shoot("guide-before-run");

    // 4. After Run checks: the engine started on request, the query's result on its lens, one note in Problems.
    const report = await vscode.commands.executeCommand<{ state: string }>(
      "vern.guide.run",
      doc.uri,
    );
    assert.strictEqual(report?.state, "ran");
    await until(
      () => vscode.languages.getDiagnostics(doc.uri).some((d) => d.code === "vern.query-done"),
      "the queries' results",
    );
    await reveal(firstQuery);
    await sleep(3000);
    await shoot("guide-after-run");
  });
});
