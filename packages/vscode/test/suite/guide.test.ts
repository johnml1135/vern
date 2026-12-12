import * as assert from "node:assert";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fwmdExtractor } from "@vern/extract";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { setSetting } from "./settings.ts";

// dist/test/guide.test.cjs -> repo root
const root = resolve(__dirname, "../../../..");
const exportFixture = join(root, "packages/fwmd/test/guides/export-small.fw.md");
const guideFixture = join(root, "packages/fieldworks/test/fixtures/guide/Guide.fwdata.xml");

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(cond(), `timed out waiting for ${what}`);
}

const hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

suite("vern guide", () => {
  test("view a Guide read only, start a working copy from it, and edit the working copy with diagnostics, formatter and preview", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();

    const dir = mkdtempSync(join(tmpdir(), "vern-guide-it-"));
    mkdirSync(join(dir, "Demo"));
    const fwdata = join(dir, "Demo", "Demo.fwdata");
    cpSync(guideFixture, fwdata);
    const before = hash(fwdata);
    const copies = join(dir, "working-copies");
    await setSetting("guide.workingCopyFolder", copies);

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

    // Starting a working copy writes a file and a sidecar into the workspace folder and nothing to the project.
    const file = await vscode.commands.executeCommand<string>("vern.guide.startWorkingCopy", {
      id: section.id,
    });
    assert.ok(file && existsSync(file), "the working copy file exists");
    assert.ok(file.startsWith(copies));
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
      "a working copy from the Guide has no errors",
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
    await vscode.window.showTextDocument(doc);
    await editor.edit((b) => b.insert(new vscode.Position(doc.lineCount, 0), "\nMore text.\n"));
    // Wait for the revision, not for any reload: a reload already queued by an earlier edit or by the
    // editor focus change above also calls guide.current, but serves the old text.
    await until(
      () => (api.guide.lastPreview()?.revision ?? 0) > (rev ?? 0),
      "the preview to reload the edited revision",
    );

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

    // A brand new working copy from the template.
    const created = await vscode.commands.executeCommand<string>("vern.guide.newWorkingCopy", {
      title: "Verbs",
      kind: "section",
    });
    assert.ok(created && existsSync(created));
    const text = readFileSync(created, "utf8");
    for (const h of ["How it works", "Examples", "In the grammar"])
      assert.ok(text.includes(`### ${h}`), h);
    assert.ok(text.includes("# Verbs"));
    // Open working copies are checked when an engine becomes ready; later tests must not find this one open.
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });
  test("interlinear findings reach the Problems panel without starting the engine, and clear on change and close", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    await ext.activate();
    const dir = mkdtempSync(join(tmpdir(), "vern-guide-problems-"));
    const file = join(dir, "example.fw.md");
    writeFileSync(
      file,
      '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n::: {.interlinear}\nword: [membaca buku]{.v}\nmorphemes: [mem-baca buku]{.v}\ngloss: AV-read\n:::\n',
    );
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const editor = await vscode.window.showTextDocument(doc);
    const found = () =>
      vscode.languages.getDiagnostics(doc.uri).filter((d) => d.source?.startsWith("vern"));
    await until(() => found().length > 0, "interlinear problems");
    const mis = found().find((d) => d.code === "guide.interlinear-misaligned");
    assert.ok(mis, "a Motif-rule finding");
    assert.strictEqual(mis.source, "vern (Motif rule)");
    assert.strictEqual(mis.range.start.line, 7, "on the word line");
    // No engine is loaded, so no live-parse (vern.*) finding; and none was started for this.
    assert.deepStrictEqual(
      found().filter((d) => String(d.code).startsWith("vern.")),
      [],
    );

    // A change clears the old findings at once, then the new revision's findings arrive.
    await editor.edit((b) => b.replace(new vscode.Range(9, 0, 9, 200), "gloss: AV-read book"));
    await until(() => found().length === 0, "the findings of a fixed example to go");

    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await until(() => vscode.languages.getDiagnostics(doc.uri).length === 0, "cleared on close");
  });

  test("a whole-Guide export saved as .fw.md opens as a Guide: language fwmd, no record-file error, Problems on its own lines, the project's vernacular, vernacular spans routed, no formatter rewrite (#244, #245, #246)", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const dir = mkdtempSync(join(tmpdir(), "vern-guide-export-"));
    mkdirSync(join(dir, "Demo"));
    const fwdata = join(dir, "Demo", "Demo.fwdata");
    cpSync(guideFixture, fwdata);
    await vscode.commands.executeCommand("vern.pickProject", { path: fwdata });

    // The small public export fixture: three sections, an old empty custom-style wrapper around the query.
    const text = readFileSync(exportFixture, "utf8");
    const file = join(dir, "guide-export.fw.md");
    writeFileSync(file, text);
    const at = (prefix: string) => text.split("\n").findIndex((l) => l.startsWith(prefix));

    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    assert.strictEqual(doc.languageId, "fwmd");
    const editor = await vscode.window.showTextDocument(doc);
    const found = () =>
      vscode.languages.getDiagnostics(doc.uri).filter((d) => d.source?.startsWith("vern"));
    await until(
      () => found().some((d) => d.code === "guide.interlinear-misaligned"),
      "the export's example to be checked",
    );
    const all = vscode.languages.getDiagnostics(doc.uri);
    assert.deepStrictEqual(
      all.filter((d) => d.severity === vscode.DiagnosticSeverity.Error),
      [],
      "no error at all",
    );
    assert.ok(!all.some((d) => d.code === "fwmd.record.record-file"), "no record-file error");
    const mis = found().filter((d) => d.code === "guide.interlinear-misaligned");
    assert.strictEqual(mis.length, 1, "only the example with the wrong gloss");
    assert.strictEqual(
      mis[0]?.range.start.line,
      at("morphemes: [ba-khan-hun]"),
      "on the export's own morphemes line",
    );
    const q = found().find((d) => String(d.code).startsWith("vern.query-"));
    assert.strictEqual(
      q?.range.start.line,
      at("```motif-query"),
      "the query is read from its wrapper",
    );
    const hint = all.find((d) => d.code === "vern.guide-export");
    assert.strictEqual(
      hint?.severity,
      vscode.DiagnosticSeverity.Hint,
      "says why Format does nothing",
    );
    assert.strictEqual(hint?.range.start.line, 0);

    // The vernacular spans are the project's language: every `{.v}` span of the export resolves to it.
    const spans = fwmdExtractor.extract(text).spans;
    const vernacular = spans.filter((sp) => sp.vernacular);
    assert.strictEqual(
      vernacular.length,
      text.split("]{.v}").length - 1,
      "every {.v} span is marked",
    );
    for (const sp of vernacular) {
      const r = await api.languages.resolve({ path: file, text }, sp);
      assert.deepStrictEqual(r?.languages, ["qaa"], "routed to the open project's vernacular");
    }

    // The formatter does not rewrite what Motif wrote.
    const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatDocumentProvider",
      doc.uri,
    );
    assert.deepStrictEqual(edits ?? [], []);

    // The preview reads the same document: the query is a block, and `.v` runs have the project's vernacular.
    await vscode.commands.executeCommand("vern.guide.openPreview");
    await until(
      () => api.guide.lastPreview()?.uri === doc.uri.toString(),
      "the preview to read the export",
    );
    const preview = api.guide.lastPreview()?.document;
    assert.ok(preview?.blocks.some((b) => b.kind === "fence" && b.fence === "motif-query"));
    assert.strictEqual(preview?.blocks.filter((b) => b.kind === "interlinear").length, 2);
    assert.strictEqual(preview?.findings.length, 0);
    const runs = preview?.blocks.flatMap((b) => (b.kind === "paragraph" ? b.runs : [])) ?? [];
    assert.strictEqual(runs.find((r) => r.text === "moso")?.ws, "qaa");
    assert.strictEqual(preview?.frontMatter?.writingSystems.qaa?.font !== undefined, true);
    assert.ok(editor);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });
});
