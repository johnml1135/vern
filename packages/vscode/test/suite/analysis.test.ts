import * as assert from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { fwdata, ID } from "./indonesian-fixture.ts";
import { setSetting } from "./settings.ts";

const root = resolve(__dirname, "../../../..");
const fakePangloss = join(root, "packages/engine/src/fake-pangloss.ts");
const transcript = join(root, "packages/engine/test/fixtures/indonesian.transcript.jsonl");

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(cond(), `timed out waiting for ${what}`);
}

function hoverText(hovers: vscode.Hover[]): string {
  return hovers
    .flatMap((h) => h.contents)
    .map((c) => (typeof c === "string" ? c : c.value))
    .join("\n");
}

suite("vern analysis", () => {
  test("hover shows morphs and the panel gets the cursor word's analysis through RPC", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();

    const dir = mkdtempSync(join(tmpdir(), "vern-an-"));
    mkdirSync(join(dir, "Indo"));
    const path = join(dir, "Indo", "Indo.fwdata");
    writeFileSync(path, fwdata);
    const bin = join(dir, "pangloss");
    writeFileSync(
      bin,
      `#!/bin/sh\n[ "$1" = "--describe" ] && exit 0\nexec node "${fakePangloss}" "${transcript}"\n`,
    );
    chmodSync(bin, 0o755);
    await setSetting("pangloss.path", bin);
    await vscode.commands.executeCommand("vern.pickProject", { path });
    assert.strictEqual(api.getIndex()?.entryIds().length, 2);

    const doc = await vscode.workspace.openTextDocument({
      content: "membaca waefrathi ng'ombe rata-rata",
    });
    const editor = await vscode.window.showTextDocument(doc);

    // Hover: morphs, glosses, the headword with its marker, and the way into the panel.
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      doc.uri,
      new vscode.Position(0, 3),
    );
    const text = hoverText(hovers);
    assert.match(text, /membaca/);
    assert.match(text, /parsed \(1\)/);
    assert.match(text, /<th[^>]*>A1<\/th>/, "analysis heading");
    assert.match(text, /Morphemes<[\s\S]*<b>meⁿ<\/b>[\s\S]*<b>baca<\/b>/, "morpheme columns");
    assert.match(
      text,
      /Lex\. Entries<[\s\S]*<td>meN-<\/td><td>baca<\/td>/,
      "headword with the prefix marker from the project index",
    );
    assert.match(text, /Lex\. Gloss<[\s\S]*<td>AV<\/td><td>read<\/td>/, "glosses");
    assert.match(text, /Lex\. Gram\. Info\.<[\s\S]*>v<\/span>/, "categories");
    assert.match(text, /<a href="command:vern\.showAnalysis[^"]*">Open in panel<\/a>/);

    const none = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      doc.uri,
      new vscode.Position(0, 12),
    );
    assert.match(hoverText(none), /not recognized/);

    // Hover takes search's whole word: an apostrophe and a single hyphen stay inside it.
    for (const word of ["ng'ombe", "rata-rata"]) {
      const at = doc.positionAt(doc.getText().indexOf(word) + 2);
      const found = await vscode.commands.executeCommand<vscode.Hover[]>(
        "vscode.executeHoverProvider",
        doc.uri,
        at,
      );
      assert.strictEqual(doc.getText(found[0]?.range), word);
    }

    // The panel asks for its state over RPC and follows the cursor to the next word.
    await vscode.commands.executeCommand("vern.showAnalysis", { word: "membaca" });
    await until(() => api.rpcCalls.includes("analysis.current"), "the panel to ask for its state");
    assert.strictEqual(api.lastAnalysis()?.word, "membaca");
    assert.deepStrictEqual(
      api.lastAnalysis()?.analyses[0]?.morphs.map((m) => m.senseId),
      [ID.meSense, ID.bacaSense],
    );

    // A project outside the catalog (a command link, the webview RPC and a stale item all take this path) is refused: nothing is analysed or loaded.
    const stranger = join(dir, "Elsewhere", "Elsewhere.fwdata");
    await vscode.commands.executeCommand("vern.showAnalysis", {
      word: "waefrathi",
      project: stranger,
    });
    assert.strictEqual(api.lastAnalysis()?.word, "membaca");
    assert.ok(!api.loadedProjects().some((l) => l.project.includes("Elsewhere")));

    const back = await vscode.window.showTextDocument(doc, { viewColumn: editor.viewColumn });
    back.selection = new vscode.Selection(0, 12, 0, 12);
    await until(() => api.lastAnalysis()?.word === "waefrathi", "the panel to follow the cursor");
    assert.strictEqual(api.lastAnalysis()?.status, "no-parse");

    // A selection lists every word; the whole-document command does the same with a plain parse.
    const multi = await vscode.workspace.openTextDocument({
      content: "membaca waefrathi\nmembaca",
    });
    const ed = await vscode.window.showTextDocument(multi, { viewColumn: editor.viewColumn });
    ed.selection = new vscode.Selection(0, 0, 0, 17);
    await vscode.commands.executeCommand("vern.showAnalysis");
    await until(() => api.lastSelection()?.mode === "full", "the selection list");
    assert.deepStrictEqual(
      api.lastSelection()?.items.map((i) => i.word),
      ["membaca", "waefrathi"],
    );

    ed.selection = new vscode.Selection(1, 0, 1, 0);
    await vscode.commands.executeCommand("vern.showDocumentAnalysis");
    await until(
      () => api.lastSelection()?.scope === "document" && api.lastSelection()?.done === 2,
      "the document list",
    );
    assert.strictEqual(api.lastSelection()?.mode, "light");
    assert.deepStrictEqual(
      api.lastSelection()?.items.map((i) => i.word),
      ["membaca", "waefrathi"],
    );
  });
});
