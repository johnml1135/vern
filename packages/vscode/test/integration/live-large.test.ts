import * as assert from "node:assert";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { takeScreenshot } from "../suite/screenshot.ts";

// #264: a Guide of about 5 MB opens in the live editor, its checks arrive from the worker, and the picture for
// docs/walkthroughs/live-guide-large.md is taken (CI uploads it in the `screens` artifact, light and dark).
// The text is the three public guides repeated as records, each copy with its own record path.
// dist/test-integration/live-large.test.cjs -> repo root
const guides = resolve(__dirname, "../../../..", "packages/fwmd/test/guides");

suite("vern large Guide in the live editor", () => {
  test("a Guide of about 5 MB opens, is checked in the worker and is shown", async function () {
    this.timeout(300_000);
    const parts = ["export-small.fw.md", "mixed-scripts.fw.md", "phonology.fw.md"].map((f) =>
      readFileSync(join(guides, f), "utf8"),
    );
    const chunks: string[] = [];
    let size = 0;
    for (let i = 0; size < 5_000_000; i++) {
      const part = (parts[i % parts.length] ?? "").replace(
        /record: "[^"]*"/g,
        `record: "/lists/GDR/GDR-${i}"`,
      );
      chunks.push(part);
      size += part.length + 1;
    }
    const file = join(mkdtempSync(join(tmpdir(), "vern-large-")), "large.fw.md");
    writeFileSync(file, chunks.join("\n"));
    const uri = vscode.Uri.file(file);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const { guide } = await ext.activate();
    const diagnosed = new Promise<void>((resolveDiag, reject) => {
      const t = setTimeout(() => reject(new Error("no diagnostics for the 5 MB Guide")), 120_000);
      const sub = vscode.languages.onDidChangeDiagnostics((e) => {
        if (!e.uris.some((u) => u.toString() === uri.toString())) return;
        clearTimeout(t);
        sub.dispose();
        resolveDiag();
      });
    });
    // #381: while the first read is on its way the status bar says so; it clears when the findings are there.
    const seen: { checking: boolean; status: string | undefined; diagnostics: number }[] = [];
    const watch = guide.onCheckingChanged(() => {
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
      seen.push({
        checking: doc ? guide.checking(doc) : false,
        status: guide.checkingStatus(),
        diagnostics: vscode.languages.getDiagnostics(uri).length,
      });
    });
    await vscode.commands.executeCommand("vscode.openWith", uri, "vern.fwmdLive");
    await diagnosed;
    await new Promise((r) => setTimeout(r, 4000));
    watch.dispose();
    assert.ok(seen.length >= 2, `the status came and went, got ${JSON.stringify(seen)}`);
    assert.strictEqual(seen[0]?.checking, true, "the read starts as checking");
    assert.match(seen[0]?.status ?? "", /Checking this large Guide\.\.\./);
    assert.strictEqual(seen[0]?.diagnostics, 0, "no findings yet while it says so");
    const end = seen[seen.length - 1];
    assert.strictEqual(end?.checking, false, "the status clears when the findings arrive");
    assert.strictEqual(end?.status, undefined);
    assert.ok((end?.diagnostics ?? 0) > 0, "the findings are there when the status clears");
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    assert.ok(doc && !guide.checking(doc));
    const shown = vscode.languages.getDiagnostics(uri).filter((d) => d.source === "fwmd");
    assert.ok(shown.length <= 2_001, `the Guide's findings are capped, got ${shown.length}`);
    // #454: edits to a Guide this size (over 160,000 lines) keep its findings, and the outline, read in the worker,
    // gains what the edits added: three edits in a row, no pause between them, then the new record is in the outline.
    const findings = () => vscode.languages.getDiagnostics(uri).filter((d) => d.source === "fwmd");
    const before = findings().length;
    assert.ok(before > 0);
    const record = (n: number) =>
      `\n---\nfwmd: 1\nrecord: "/lists/GDR/GDR-${n}"\nguid: 0a0a0a0a-0000-4000-8000-00000000${n}\nparent: ""\nposition: ${n}\n---\n\n# Edit ${n}\n`;
    for (const n of [9001, 9002, 9003]) {
      const edit = new vscode.WorkspaceEdit();
      edit.insert(uri, new vscode.Position(doc.lineCount, 0), record(n));
      assert.ok(await vscode.workspace.applyEdit(edit));
      assert.ok(findings().length > 0, "Problems keeps the last findings while typing");
      await new Promise((r) => setTimeout(r, 100));
    }
    const names = async () =>
      JSON.stringify(
        await vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
          "vscode.executeDocumentSymbolProvider",
          uri,
        ),
      );
    const deadline = Date.now() + 120_000;
    while (!(await names()).includes("GDR-9003") && Date.now() < deadline) {
      assert.ok(findings().length > 0, "Problems keeps the last findings until a newer read ends");
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.ok(
      (await names()).includes("GDR-9003"),
      "the outline shows the record the last edit added",
    );
    assert.ok(findings().length > 0, "Problems has findings after the edits");
    await takeScreenshot("live-guide-large", { theme: "both", settleMs: 1500 });

    // The pictures of the wait itself: close the Guide, open it again in each theme and shoot while the status shows.
    for (const theme of ["light", "dark"] as const) {
      let shot = false;
      for (let attempt = 0; attempt < 3 && !shot; attempt++) {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await new Promise((r) => setTimeout(r, 2000));
        let started = false;
        const sub = guide.onCheckingChanged(() => {
          started = true;
        });
        await vscode.commands.executeCommand("vscode.openWith", uri, "vern.fwmdLive");
        for (let i = 0; i < 100 && !started; i++) await new Promise((r) => setTimeout(r, 20));
        sub.dispose();
        if (!started) continue;
        await takeScreenshot(`live-guide-large-checking.${theme}`, { theme, settleMs: 300 });
        const open = vscode.workspace.textDocuments.find(
          (d) => d.uri.toString() === uri.toString(),
        );
        // The read must still have been running when the picture was taken, or it shows the finished page.
        shot = open !== undefined && guide.checking(open);
        if (!shot)
          console.log(
            `live-guide-large-checking (${theme}): the read ended before the shot, again`,
          );
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    }
  });
});
