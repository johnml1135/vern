import * as assert from "node:assert";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fwmdExtractor } from "@vern/extract";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import type { GuideRunReport } from "../../src/features/guide.ts";
import { bigGuide } from "./guide-fixture.ts";
import { fwdata, ID } from "./indonesian-fixture.ts";
import { setSetting } from "./settings.ts";

// dist/test/guide.test.cjs -> repo root
const root = resolve(__dirname, "../../../..");
const exportFixture = join(root, "packages/fwmd/test/guides/export-small.fw.md");
const guideFixture = join(root, "packages/fieldworks/test/fixtures/guide/Guide.fwdata.xml");
const fakePangloss = join(root, "packages/engine/src/fake-pangloss.ts");
const transcript = join(root, "packages/engine/test/fixtures/indonesian.transcript.jsonl");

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
  test("a gloss in a list item raises no unsupported-markup problem, and the export writes the examples as Pandoc example lists (#331, #333)", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    await ext.activate();
    const dir = mkdtempSync(join(tmpdir(), "vern-guide-export-examples-"));
    const file = join(dir, "numbers.fw.md");
    const gloss = (id: string) =>
      `\`\`\`{.gloss #${id}}\n\\tx-id  membaca buku\n\\mb-id  mem-baca buku\n\\ge-en   AV-read book\n\`\`\``;
    writeFileSync(
      file,
      `---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n- An item:\n\n  ${gloss("in-list").split("\n").join("\n  ")}\n\n${gloss("top")}\n\nSee [(2)](#top).\n`,
    );
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    await vscode.window.showTextDocument(doc);
    await until(
      () => vscode.languages.getDiagnostics(doc.uri).length >= 0,
      "the diagnostics to be computed",
    );
    assert.deepStrictEqual(
      vscode.languages
        .getDiagnostics(doc.uri)
        .filter((d) => d.code === "fwmd.syntax.unsupported-markup"),
      [],
    );
    const target = await vscode.commands.executeCommand<string>("vern.guide.exportExamples");
    assert.ok(target?.endsWith("numbers.pandoc.md"));
    const out = readFileSync(target, "utf8");
    assert.ok(out.includes("(@top)\n\n    ```{.gloss #top}"), out);
    assert.ok(out.includes("See (@top)."), out);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });
  test("gloss findings reach the Problems panel without starting the engine, and clear on change and close", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    await ext.activate();
    const dir = mkdtempSync(join(tmpdir(), "vern-guide-problems-"));
    const file = join(dir, "example.fw.md");
    writeFileSync(
      file,
      '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n```{.gloss}\n\\tx-id  membaca buku\n\\mb-id  mem-baca buku\n\\ge-en   AV-read\n```\n',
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
    await editor.edit((b) => b.replace(new vscode.Range(9, 0, 9, 200), "\\ge-en   AV-read book"));
    await until(() => found().length === 0, "the findings of a fixed example to go");
    await until(
      () => vscode.languages.getDiagnostics(doc.uri).length === 0,
      `the fixed example's reader findings to go (left: ${JSON.stringify(vscode.languages.getDiagnostics(doc.uri).map((d) => [d.code, d.message]))})`,
    );

    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await until(() => vscode.languages.getDiagnostics(doc.uri).length === 0, "cleared on close");
  });

  test("an edit followed at once by a close leaves no findings behind for the closed file (#391)", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    await ext.activate();
    const dir = mkdtempSync(join(tmpdir(), "vern-guide-closed-"));
    const file = join(dir, "removed.fw.md");
    writeFileSync(
      file,
      '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n::: {.interlinear}\nword: a\n:::\n',
    );
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const editor = await vscode.window.showTextDocument(doc);
    const mine = () => vscode.languages.getDiagnostics(doc.uri).filter((d) => d.source === "fwmd");
    await until(() => mine().length > 0, "the removed-syntax finding");
    // The edit queues a debounced re-check; the close comes before it runs.
    await editor.edit((b) => b.insert(new vscode.Position(8, 0), "\nmore\n"));
    // Saved, so closing the editor closes the document instead of asking to save it.
    await doc.save();
    const stray = new Promise<boolean>((resolve) => {
      const sub = vscode.languages.onDidChangeDiagnostics((e) => {
        if (doc.isClosed && e.uris.some((u) => u.toString() === doc.uri.toString())) {
          sub.dispose();
          resolve(true);
        }
      });
      // Bounded wait for the event a stray re-check would raise; the fixed code never raises it.
      setTimeout(() => {
        sub.dispose();
        resolve(false);
      }, 2500);
    });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await until(() => doc.isClosed, "the document to close");
    await stray;
    assert.deepStrictEqual(
      vscode.languages
        .getDiagnostics(doc.uri)
        .map((d) => [d.source, d.code]),
      [],
      "a closed file keeps no findings",
    );
  });

  test("an edit followed at once by a close leaves no findings behind for the closed file (#391)", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    await ext.activate();
    const dir = mkdtempSync(join(tmpdir(), "vern-guide-closed-"));
    const file = join(dir, "removed.fw.md");
    writeFileSync(
      file,
      '---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n::: {.interlinear}\nword: a\n:::\n',
    );
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const editor = await vscode.window.showTextDocument(doc);
    const mine = () => vscode.languages.getDiagnostics(doc.uri).filter((d) => d.source === "fwmd");
    await until(() => mine().length > 0, "the removed-syntax finding");
    // The edit queues a debounced re-check; the close comes before it runs.
    await editor.edit((b) => b.insert(new vscode.Position(8, 0), "\nmore\n"));
    await doc.save();
    const stray = new Promise<boolean>((resolve) => {
      const sub = vscode.languages.onDidChangeDiagnostics((e) => {
        if (doc.isClosed && e.uris.some((u) => u.toString() === doc.uri.toString())) {
          sub.dispose();
          resolve(true);
        }
      });
      // Bounded wait for the event a stray re-check would raise; the fixed code never raises it.
      setTimeout(() => {
        sub.dispose();
        resolve(false);
      }, 2500);
    });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    rmSync(dir, { recursive: true, force: true });
    await until(() => doc.isClosed, "the document to close");
    await stray;
    assert.deepStrictEqual(
      vscode.languages.getDiagnostics(doc.uri).map((d) => [d.source, d.code]),
      [],
      "a closed file keeps no findings",
    );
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
    // FWMD calls a gloss that does not line up an error (R-L2-4); the fixture's second example is that one.
    assert.deepStrictEqual(
      all.filter((d) => d.severity === vscode.DiagnosticSeverity.Error).map((d) => d.code),
      ["fwmd.gloss.misaligned"],
      "no error but the example with the wrong gloss",
    );
    assert.ok(!all.some((d) => d.code === "fwmd.record.record-file"), "no record-file error");
    const mis = found().filter((d) => d.code === "guide.interlinear-misaligned");
    assert.strictEqual(mis.length, 1, "only the example with the wrong gloss");
    assert.strictEqual(
      mis[0]?.range.start.line,
      at("\\tx-qaa  bakhanhun"),
      "on the export's own word line",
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

    // The export's front matter names no vernacular, so its `{.v}` spans are in no language (FWMD R-L1-4): the
    // extractor says so, and the host does not guess the open project's.
    const extracted = fwmdExtractor.extract(text);
    const bare = text.split("]{.v}").length - 1;
    assert.strictEqual(
      extracted.diagnostics.filter((d) => d.code === "fwmd.lang.no-vernacular").length,
      bare,
      "every bare {.v} span is reported",
    );
    for (const sp of extracted.spans) {
      const r = await api.languages.resolve({ path: file, text }, sp);
      // A gloss's \tx-qaa tier names its language itself (#332); every other span here has none and is not guessed.
      assert.deepStrictEqual(r?.languages, sp.languages ?? [], "no language is guessed for it");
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
    assert.strictEqual(preview?.blocks.filter((b) => b.kind === "gloss").length, 2);
    assert.deepStrictEqual(
      preview?.findings.map((f) => f.id),
      ["fwmd.gloss.misaligned"],
    );
    const runs = preview?.blocks.flatMap((b) => (b.kind === "paragraph" ? b.runs : [])) ?? [];
    assert.strictEqual(runs.find((r) => r.text === "moso")?.ws, "qaa");
    assert.strictEqual(preview?.frontMatter?.writingSystems?.qaa?.font !== undefined, true);
    assert.ok(editor);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("a Guide has an outline, folds and lenses, and Run checks starts the engine its queries need (#251, #250, #249)", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const dir = mkdtempSync(join(tmpdir(), "vern-guide-nav-"));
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
    // Spell check off: it would read the Guide's text through the engine. The Words view may still warm the engine
    // in the background after the project is picked, so this test does not claim the engine is cold; that is the unit
    // tests' claim (guide-run.test.ts) and the Problems rows below follow whichever state it is in.
    await setSetting("spell.enabled", false);
    try {
      const file = join(dir, "nav.fw.md");
      const run = `motif query words --where 'morph(entry:${ID.bacaEntry})'`;
      const corpus = "motif query corpus forms --group-by parse.state";
      writeFileSync(
        file,
        [
          "---",
          "fwmd: 1",
          'analysis: "en"',
          'vernacular: "id"',
          "---",
          "",
          "# GDR-1 Verbs",
          "",
          "## GDR-2 Reading",
          "",
          "### How it works",
          "",
          `\`\`\`motif-query\nid: q1\nrun: ${run}\n\`\`\``,
          "",
          `\`\`\`motif-query\nid: q2\nrun: ${corpus}\n\`\`\``,
          "",
          "### Decisions",
          "",
          "- one",
          "",
        ].join("\n"),
      );
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      await vscode.window.showTextDocument(doc);
      assert.strictEqual(doc.languageId, "fwmd");

      // Outline, breadcrumbs and Go to Symbol read this provider.
      const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
        "vscode.executeDocumentSymbolProvider",
        doc.uri,
      );
      const show = (list: readonly vscode.DocumentSymbol[], depth = 0): string[] =>
        list.flatMap((x) => [`${"  ".repeat(depth)}${x.name}`, ...show(x.children, depth + 1)]);
      assert.deepStrictEqual(show(symbols), [
        "GDR-1 Verbs",
        "  GDR-2 Reading",
        "    How it works",
        "      motif-query: q1",
        "      motif-query: q2",
        "    Decisions",
      ]);

      // Folding, where this VS Code has the command for it.
      if (
        (await vscode.commands.getCommands(true)).includes("vscode.executeFoldingRangeProvider")
      ) {
        const folds = await vscode.commands.executeCommand<vscode.FoldingRange[]>(
          "vscode.executeFoldingRangeProvider",
          doc.uri,
        );
        assert.ok(folds.some((f) => f.start === 0 && f.kind === vscode.FoldingRangeKind.Region));
        assert.ok(
          folds.some((f) => f.start === 10),
          "the ### heading folds",
        );
      }

      // A lens on the Guide and one on the query Vern runs; none on the Motif corpus query.
      const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>(
        "vscode.executeCodeLensProvider",
        doc.uri,
      );
      assert.deepStrictEqual(
        lenses.map((l) => [l.range.start.line, l.command?.title]),
        [
          [0, "$(play) Run checks"],
          [12, "$(play) Run query"],
        ],
      );

      // The corpus query is one information note, never a warning, whatever the engine's state.
      const vern = () =>
        vscode.languages.getDiagnostics(doc.uri).filter((d) => d.source === "vern");
      await until(() => vern().length > 0, "the query problems");
      const seen = () =>
        JSON.stringify(vern().map((d) => [d.code, d.severity, d.message.slice(0, 90)]));
      const notes = vern().filter((d) => d.code === "vern.query-unsupported");
      assert.strictEqual(notes.length, 1, `one note for the corpus query; Problems are ${seen()}`);
      assert.strictEqual(notes[0]?.severity, vscode.DiagnosticSeverity.Information);

      // The preview's own Run checks button (#270) does what the lens does: it starts the engine, then the query has
      // a result and the "not started" note is gone. The button is in the preview's DOM (GuideView.test.tsx); this is its call.
      await vscode.commands.executeCommand("vern.guide.openPreview");
      await until(() => api.guide.rpcCalls.includes("guide.current"), "the preview");
      const pressed = await api.guide.pressRunChecks();
      assert.strictEqual(pressed.state, "ran");
      assert.strictEqual(api.guide.rpcCalls.at(-1), "guide.run");
      // The lens and the title button run the same command.
      const report = await vscode.commands.executeCommand<GuideRunReport>(
        "vern.guide.run",
        doc.uri,
      );
      assert.strictEqual(report?.state, "ran");
      // The fixture's PanGloss lists no `screen` capability, so the query cannot finish here (`done` is proven with
      // a fake engine in guide-run.test.ts). What this proves is that the engine is running and answered the query:
      // the row is the engine's refusal, not "not run".
      await until(
        () =>
          vern().some(
            (d) => d.code === "vern.query-error" && /does not list screen/.test(d.message),
          ),
        "the engine's answer to the query",
      );
      assert.ok(
        !vern().some((d) => d.code === "vern.query-not-started"),
        `the query ran; Problems are ${seen()}`,
      );
    } finally {
      await setSetting("spell.enabled", undefined);
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("a Guide of real size (about 1,600 lines, 30 sections, 12 queries) has its outline, folds, lenses and one note, and Run checks answers its queries (#251, #250, #249)", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const dir = mkdtempSync(join(tmpdir(), "vern-guide-big-"));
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
    await setSetting("spell.enabled", false);
    try {
      const big = bigGuide(ID.bacaEntry, "id");
      assert.ok(big.lines > 1500, `a real-sized Guide, ${big.lines} lines`);
      const file = join(dir, "big.fw.md");
      writeFileSync(file, big.text);
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      await vscode.window.showTextDocument(doc);

      const started = Date.now();
      const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
        "vscode.executeDocumentSymbolProvider",
        doc.uri,
      );
      const asked = Date.now() - started;
      const count = (l: readonly vscode.DocumentSymbol[]): number =>
        l.reduce((n, x) => n + 1 + count(x.children), 0);
      assert.strictEqual(symbols.length, big.parts, "one top-level symbol per part");
      assert.strictEqual(count(symbols), big.headings + big.runnableQueries + big.corpusQueries);
      const withSections = symbols.filter((p) =>
        p.children.some((c) => c.kind === vscode.SymbolKind.Namespace),
      );
      assert.strictEqual(
        withSections.reduce(
          (n, p) => n + p.children.filter((c) => c.kind === vscode.SymbolKind.Namespace).length,
          0,
        ),
        big.sections,
        "sections sit under their parts",
      );
      assert.ok(asked < 2000, `the outline of ${big.lines} lines took ${asked} ms`);

      if (
        (await vscode.commands.getCommands(true)).includes("vscode.executeFoldingRangeProvider")
      ) {
        const folds = await vscode.commands.executeCommand<vscode.FoldingRange[]>(
          "vscode.executeFoldingRangeProvider",
          doc.uri,
        );
        assert.ok(folds.length >= big.headings, `${folds.length} folds`);
      }

      const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>(
        "vscode.executeCodeLensProvider",
        doc.uri,
      );
      assert.strictEqual(
        lenses.length,
        1 + big.runnableQueries,
        "Run checks and one Run query each",
      );

      const vern = () =>
        vscode.languages.getDiagnostics(doc.uri).filter((d) => d.source === "vern");
      await until(() => vern().length > 0, "the Guide's problems");
      const notes = vern().filter((d) => d.code === "vern.query-unsupported");
      assert.strictEqual(notes.length, 1, "six Motif corpus queries are one note");
      assert.ok(notes[0]?.message.startsWith(`${big.corpusQueries} queries use Motif queries`));

      const report = await vscode.commands.executeCommand<GuideRunReport>(
        "vern.guide.run",
        doc.uri,
      );
      assert.strictEqual(report?.state, "ran");
      // The fixture's PanGloss lists no `screen`, so each query ends as the engine's refusal (the real binary's results
      // are in the README screenshots job); what matters here is that none is left "not run".
      await until(
        () => vern().filter((d) => d.code === "vern.query-error").length === big.runnableQueries,
        `${big.runnableQueries} answered queries`,
      );
      assert.ok(!vern().some((d) => d.code === "vern.query-not-started"));
      assert.strictEqual(vern().filter((d) => d.code === "vern.query-unsupported").length, 1);
    } finally {
      await setSetting("spell.enabled", undefined);
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });
});
