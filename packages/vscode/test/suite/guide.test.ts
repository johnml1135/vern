import * as assert from "node:assert";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

// dist/test/guide.test.cjs -> repo root
const root = resolve(__dirname, "../../../..");
const guideFixture = join(root, "packages/fieldworks/test/fixtures/guide/Guide.fwdata.xml");

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(cond(), `timed out waiting for ${what}`);
}

const hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

suite("vern guide", () => {
  test("view a Guide read only, draft from it, and edit the draft with diagnostics, formatter and preview", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();

    const dir = mkdtempSync(join(tmpdir(), "vern-guide-it-"));
    mkdirSync(join(dir, "Demo"));
    const fwdata = join(dir, "Demo", "Demo.fwdata");
    cpSync(guideFixture, fwdata);
    const before = hash(fwdata);
    const drafts = join(dir, "drafts");
    await vscode.workspace
      .getConfiguration("vern")
      .update("guide.draftFolder", drafts, vscode.ConfigurationTarget.Global);

    await vscode.commands.executeCommand("vern.pickProject", { path: fwdata });
    const nodes = api.guide.nodes();
    assert.deepStrictEqual(
      nodes.map((n) => n.abbreviation),
      ["GDR-1", "GDR-2"],
    );
    const section = nodes[1];
    assert.ok(section);

    // The viewer: a vern-guide: document with the section's fwmd text, in the fwmd language.
    const uri = await vscode.commands.executeCommand<string>("vern.guide.open", { id: section.id });
    assert.ok(uri?.startsWith("vern-guide:"), `got ${uri}`);
    const viewed = vscode.workspace.textDocuments.find((d) => d.uri.scheme === "vern-guide");
    assert.ok(viewed);
    assert.strictEqual(viewed.languageId, "fwmd");
    assert.ok(viewed.getText().includes("## GDR-2 Nasal assimilation"));
    assert.ok(viewed.getText().includes("```motif-query"));

    // Drafting writes a file and a sidecar into the workspace folder and nothing to the project.
    const file = await vscode.commands.executeCommand<string>("vern.guide.startDraft", {
      id: section.id,
    });
    assert.ok(file && existsSync(file), "the draft file exists");
    assert.ok(file.startsWith(drafts));
    const sidecar = JSON.parse(readFileSync(`${file}.json`, "utf8"));
    assert.strictEqual(sidecar.project, fwdata);
    assert.strictEqual(sidecar.items[0].id, "GDR-2");
    assert.match(sidecar.baseHash, /^[0-9a-f]{64}$/);
    assert.strictEqual(hash(fwdata), before, "the project file is untouched");

    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    assert.strictEqual(doc.languageId, "fwmd");
    const editor = await vscode.window.showTextDocument(doc);
    assert.ok(doc.getText().startsWith("---\nfwmd: 1\n"));
    assert.deepStrictEqual(
      vscode.languages.getDiagnostics(doc.uri).filter((d) => d.severity === 0),
      [],
      "a draft from the Guide has no errors",
    );

    // Diagnostics: raw HTML is not fwmd.
    await editor.edit((b) => b.insert(new vscode.Position(doc.lineCount, 0), "\n<div>raw</div>\n"));
    await until(
      () =>
        vscode.languages
          .getDiagnostics(doc.uri)
          .some((d) => d.code === "fwmd.syntax.unsupported-markup"),
      "a diagnostic for raw HTML",
    );
    // The formatter leaves a document with errors alone.
    const blocked = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatDocumentProvider",
      doc.uri,
    );
    assert.deepStrictEqual(blocked ?? [], []);

    // Fix it, make the layout non canonical, and format: the second pass changes nothing.
    await editor.edit((b) =>
      b.replace(
        new vscode.Range(0, 0, doc.lineCount, 0),
        `${doc.getText().replace(/\n<div>raw<\/div>\n$/, "")}\n\n\n\nExtra   words here.\n`,
      ),
    );
    const first = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatDocumentProvider",
      doc.uri,
    );
    assert.ok(first && first.length > 0, "the formatter changed the layout");
    const we = new vscode.WorkspaceEdit();
    we.set(doc.uri, first);
    await vscode.workspace.applyEdit(we);
    const again = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatDocumentProvider",
      doc.uri,
    );
    assert.deepStrictEqual(again ?? [], [], "formatting is idempotent");

    // Preview: the webview asks for the document over RPC and gets it again after an edit.
    await vscode.commands.executeCommand("vern.guide.openPreview");
    await until(
      () => api.guide.rpcCalls.includes("guide.current"),
      "the preview to ask for the document",
    );
    const rev = api.guide.lastPreview()?.revision;
    assert.ok(api.guide.lastPreview()?.document.blocks.some((b) => b.kind === "heading"));
    const calls = api.guide.rpcCalls.length;
    await vscode.window.showTextDocument(doc);
    await editor.edit((b) => b.insert(new vscode.Position(doc.lineCount, 0), "\nMore text.\n"));
    await until(() => api.guide.rpcCalls.length > calls, "the preview to reload after an edit");
    assert.ok((api.guide.lastPreview()?.revision ?? 0) > (rev ?? 0));

    // Scroll sync: every block has a source line, in order.
    const lines = api.guide.blockLines();
    assert.ok(lines.length > 3 && lines.every((l, i) => i === 0 || l >= (lines[i - 1] ?? 0)));
    // Long enough to scroll, so a reveal can put a block at the top of the editor.
    await vscode.window.showTextDocument(doc);
    await editor.edit((b) =>
      b.insert(
        new vscode.Position(doc.lineCount, 0),
        `\n${Array.from({ length: 300 }, (_, i) => `Filler ${i}.`).join("\n\n")}\n`,
      ),
    );
    await until(
      () => api.guide.blockLines().length > lines.length + 100,
      "the preview mapping to see the filler",
    );
    const posted = api.guide.scrollsPosted();
    assert.strictEqual(api.guide.reveal(2), lines[2]);
    const topLine = () =>
      vscode.window.visibleTextEditors.find((e) => e.document === doc)?.visibleRanges[0]?.start
        .line;
    // VS Code leaves a few lines of context above an AtTop reveal, so the block is near the top, not on it.
    const near = () => {
      const t = topLine();
      return t !== undefined && t <= (lines[2] ?? 0) && (lines[2] ?? 0) - t <= 8;
    };
    for (let i = 0; i < 60 && !near(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(
      near(),
      `block 2 (line ${lines[2]}) is at the top of the editor; top is ${topLine()}`,
    );
    // The reveal is the host's own scroll; it must not be sent back to the preview.
    await new Promise((r) => setTimeout(r, 700));
    assert.strictEqual(api.guide.scrollsPosted(), posted, "no echo to the preview");
    // A scroll the reader makes is sent: reveal far down the file by hand.
    const last = api.guide.blockLines().length - 1;
    editor.revealRange(
      new vscode.Range(doc.lineCount - 1, 0, doc.lineCount - 1, 0),
      vscode.TextEditorRevealType.AtTop,
    );
    await until(() => api.guide.scrollsPosted() > posted, "the preview to be told of the scroll");
    assert.ok(last > 2);

    // The link picker inserts a canonical link to a Guide section (the guid skips the quick pick).
    await vscode.window.showTextDocument(doc);
    const at = new vscode.Position(doc.lineCount, 0);
    editor.selection = new vscode.Selection(at, at);
    const markup = await vscode.commands.executeCommand<string>("vern.guide.insertLink", {
      guid: section.id,
    });
    assert.strictEqual(markup, `[Nasal assimilation](/objects/${section.id}){.name}`);
    assert.ok(doc.getText().includes(markup));

    // A brand new draft from the template.
    const created = await vscode.commands.executeCommand<string>("vern.guide.newDraft", {
      title: "Verbs",
      kind: "section",
    });
    assert.ok(created && existsSync(created));
    const text = readFileSync(created, "utf8");
    for (const h of ["How it works", "Examples", "In the grammar"])
      assert.ok(text.includes(`### ${h}`), h);
    assert.ok(text.includes("# Verbs"));
  });
});
