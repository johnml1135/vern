import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { setSetting } from "./settings.ts";
import { guideWithMisalignedExamples, guideWithMisspelledWords } from "./shown-guide.ts";

// A document shown only in a custom editor (no text editor) counts as shown. The stand-in editor is
// test/shown-editor-ext, loaded beside vern with the live Guide editor's viewType. The Guides are generated, as long
// as the tam Guide (1,647 lines); the spell test runs only in the `live` job (the pinned PanGloss on the MIT witness).
const VIEW_TYPE = "vern.fwmdLive";
const bin = process.env.PANGLOSS_BIN;
const witness = process.env.VERN_TEST_FWDATA;
// Pictures for docs/walkthroughs/problems-in-any-tab.md: set by hand under xvfb (`import` shoots the X screen).
const shots = process.env.VERN_SHOWN_SHOTS;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(cond: () => boolean, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond() && Date.now() < deadline) await sleep(50);
  assert.ok(cond(), `timed out waiting for ${what}`);
}

const customTab = (uri: vscode.Uri) =>
  vscode.window.tabGroups.all
    .flatMap((g) => g.tabs)
    .find(
      (t) => t.input instanceof vscode.TabInputCustom && t.input.uri.toString() === uri.toString(),
    );

const textEditorsOf = (uri: vscode.Uri) =>
  vscode.window.visibleTextEditors.filter((e) => e.document.uri.toString() === uri.toString());

/** Opens a Guide working copy in the stand-in editor only, and waits until nothing else shows it. */
async function openInCustomEditor(text: string): Promise<vscode.Uri> {
  const file = join(mkdtempSync(join(tmpdir(), "vern-shown-")), "example.fw.md");
  writeFileSync(file, text);
  const uri = vscode.Uri.file(file);
  await vscode.commands.executeCommand("vscode.openWith", uri, VIEW_TYPE);
  await until(() => customTab(uri) !== undefined, "the custom editor tab");
  assert.deepStrictEqual(textEditorsOf(uri), [], "no text editor shows the document");
  return uri;
}

const vernProblems = (uri: vscode.Uri) =>
  vscode.languages.getDiagnostics(uri).filter((d) => d.source?.startsWith("vern"));

suite("vern shown documents", () => {
  test("a 1,600-line Guide in a custom editor gets its Guide-check Problems, and they stop when its tab closes", async function () {
    this.timeout(60_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    await ext.activate();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const guide = guideWithMisalignedExamples(110, 5);
    assert.ok(guide.lines >= 1600, `a real-sized Guide, got ${guide.lines} lines`);
    assert.strictEqual(guide.planted.length, 22);
    const uri = await openInCustomEditor(guide.text);

    const started = Date.now();
    const misaligned = () =>
      vernProblems(uri).filter((d) => d.code === "guide.interlinear-misaligned");
    await until(() => misaligned().length > 0, "interlinear problems", 30_000);
    // The checks run once on the whole document: every planted example is reported, each on its word line.
    await until(() => misaligned().length === guide.planted.length, "all 22 problems", 30_000);
    assert.deepStrictEqual(
      misaligned()
        .map((d) => d.range.start.line)
        .sort((a, b) => a - b),
      guide.planted,
    );
    assert.ok(Date.now() - started < 30_000, "the problems arrive within the time budget");
    assert.deepStrictEqual(textEditorsOf(uri), [], "still no text editor");

    const tab = customTab(uri);
    assert.ok(tab);
    await vscode.window.tabGroups.close(tab);
    await until(() => vernProblems(uri).length === 0, "the problems to clear when the tab closes");
  });

  test("a 1,600-line Guide in a custom editor is spell checked whole, and stops when its tab closes, on the witness", async function () {
    if (!bin || !witness) return this.skip();
    this.timeout(180_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    await setSetting("pangloss.path", bin);
    await vscode.commands.executeCommand("vern.pickProject", { path: witness });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    // tada is not accepted by the witness grammar (taga and ga are); the words are vernacular spans.
    const guide = guideWithMisspelledWords(103, 4);
    assert.ok(guide.lines >= 1600, `a real-sized Guide, got ${guide.lines} lines`);
    assert.strictEqual(guide.planted.length, 25);
    const uri = await openInCustomEditor(guide.text);

    await until(() => api.spellFindings(uri).length > 0, "a first spell finding", 60_000);
    // Whole-document batches, no visible range to lead: the last planted word, near the end, is found too.
    await until(
      () => api.spellFindings(uri).length === guide.planted.length,
      `all ${guide.planted.length} spell findings`,
      90_000,
    ).catch((e) => {
      const found = api.spellFindings(uri);
      throw new Error(
        `${e.message}: ${found.length} found, lines ${found.map((f) => f.start).slice(0, 40)}`,
      );
    });
    const spell = () =>
      vscode.languages.getDiagnostics(uri).filter((d) => d.source === "Vern spell");
    assert.deepStrictEqual(
      spell()
        .map((d) => d.range.start.line)
        .sort((a, b) => a - b),
      guide.planted,
      "a squiggle on each planted word and nowhere else",
    );
    assert.deepStrictEqual(textEditorsOf(uri), [], "still no text editor");

    const tab = customTab(uri);
    assert.ok(tab);
    await vscode.window.tabGroups.close(tab);
    await until(
      () => api.spellFindings(uri).length === 0,
      "the findings to go when the tab closes",
    );
    await until(() => spell().length === 0, "the squiggles to go when the tab closes");
  });

  test("pictures of the Problems panel for a document shown only in a custom editor", async function () {
    if (!shots) return this.skip();
    this.timeout(240_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const cfg = vscode.workspace.getConfiguration();
    const g = vscode.ConfigurationTarget.Global;
    if (bin && witness) {
      await setSetting("pangloss.path", bin);
      await vscode.commands.executeCommand("vern.pickProject", { path: witness });
    }
    for (const [key, value] of Object.entries({
      "workbench.startupEditor": "none",
      "editor.minimap.enabled": false,
      "workbench.tips.enabled": false,
      "workbench.secondarySideBar.defaultVisibility": "hidden",
      "workbench.layoutControl.enabled": false,
    }))
      await cfg.update(key, value, g);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    await vscode.commands.executeCommand("workbench.action.closeSidebar");

    // A short Guide: one misaligned example and one word the grammar rejects, so the panel is readable.
    const text =
      '---\nfwmd: 1\nanalysis: "fr"\nvernacular: "en"\n---\n\n# Prefixes\n\n## GA-1 The prefix\n\nThe form [taga]{.v} is a word, and so is [ga]{.v}. A person wrote [tada]{.v} here.\n\n::: {.interlinear}\nword: [taga ga]{.v}\nmorphemes: [taga ga]{.v}\ngloss: PFX-root\n:::\n';
    const uri = await openInCustomEditor(text);
    if (bin && witness)
      await until(() => api.spellFindings(uri).length > 0, "a spell finding", 60_000);
    await sleep(6000);
    mkdirSync(shots, { recursive: true });
    for (const [theme, name] of [
      ["Default Light Modern", "light"],
      ["Default Dark Modern", "dark"],
    ] as const) {
      await cfg.update("workbench.colorTheme", theme, g);
      await vscode.commands.executeCommand("workbench.panel.markers.view.focus");
      await sleep(3000);
      await vscode.commands.executeCommand("notifications.clearAll");
      execFileSync("import", [
        "-window",
        "root",
        join(shots, `${process.env.VERN_SHOWN_PHASE ?? "after"}-${name}.png`),
      ]);
    }
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });
});
