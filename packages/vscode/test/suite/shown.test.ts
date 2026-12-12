import * as assert from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { setSetting } from "./settings.ts";

// A document shown only in a custom editor (no text editor) counts as shown. The stand-in editor is
// test/shown-editor-ext, loaded beside vern with the live Guide editor's viewType.
const VIEW_TYPE = "vern.fwmdLive";
const bin = process.env.PANGLOSS_BIN;
const witness = process.env.VERN_TEST_FWDATA;

async function until(cond: () => boolean, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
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

suite("vern shown documents", () => {
  test("Guide checks reach the Problems panel for a document in a custom editor, and stop when its tab closes", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    await ext.activate();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const uri = await openInCustomEditor(
      '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n::: {.interlinear}\nword: [membaca buku]{.v}\nmorphemes: [mem-baca buku]{.v}\ngloss: AV-read\n:::\n',
    );
    const found = () =>
      vscode.languages.getDiagnostics(uri).filter((d) => d.source?.startsWith("vern"));
    await until(() => found().length > 0, "interlinear problems for the custom editor");
    assert.strictEqual(
      found().find((d) => d.code === "guide.interlinear-misaligned")?.range.start.line,
      7,
    );
    assert.deepStrictEqual(textEditorsOf(uri), [], "still no text editor");

    const tab = customTab(uri);
    assert.ok(tab);
    await vscode.window.tabGroups.close(tab);
    await until(() => found().length === 0, "the problems to clear when the tab closes");
  });

  test("a document in a custom editor is spell checked, and stops when its tab closes, on the witness", async function () {
    if (!bin || !witness) return this.skip();
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    await setSetting("pangloss.path", bin);
    await vscode.commands.executeCommand("vern.pickProject", { path: witness });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    // tada is not accepted by the witness grammar (taga is); the words are vernacular spans.
    const uri = await openInCustomEditor(
      '---\nfwmd: 1\nanalysis: "en"\nvernacular: "en"\n---\n\nThe word [tada]{.v} is not a word.\n',
    );
    await until(() => api.spellFindings(uri).length > 0, "a spell finding for tada", 60_000);
    assert.deepStrictEqual(textEditorsOf(uri), [], "still no text editor");
    assert.ok(
      vscode.languages.getDiagnostics(uri).some((d) => d.source === "Vern spell"),
      "the squiggle is published as a diagnostic",
    );

    const tab = customTab(uri);
    assert.ok(tab);
    await vscode.window.tabGroups.close(tab);
    await until(
      () => api.spellFindings(uri).length === 0,
      "the findings to go when the tab closes",
    );
  });
});
