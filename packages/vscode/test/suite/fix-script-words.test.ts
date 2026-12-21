import * as assert from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { applyScriptFix } from "../../src/features/words-fix-apply.ts";
import { planFix, scriptFixOf } from "../../src/words-fix.ts";

// The fix action in a real window, on a recorded classify reply (the public tam sample has no wrong-script word, so the
// integration suite cannot reach it): PanGloss's `evidence.fix` is turned into one WorkspaceEdit over the word's places.
// The file name sorts before pool.test.ts: this host runs the files in reverse name order, so this suite runs after the pool
// suite and what it opens (documents the spell check may ask an engine about) cannot be in flight while the pool counts engines.
suite("vern wrong-script fix (vern#538)", () => {
  /** Closes the editors and waits until the window has let go of the documents under `dir` (a spell check may still hold them). */
  const release = async (dir: string): Promise<void> => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const deadline = Date.now() + 5000;
    while (
      vscode.workspace.textDocuments.some((d) => d.uri.fsPath.startsWith(dir)) &&
      Date.now() < deadline
    )
      await new Promise((r) => setTimeout(r, 50));
  };

  const word = "t\u0430y"; // Cyrillic a
  const verdict = {
    class: "undecided" as const,
    bucket: "wrong-script" as const,
    evidence: {
      fix: {
        word: "tay",
        changes: [{ at: 1, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
      },
    },
  };
  const occurrencesIn = (path: string, text: string) => {
    const out = [];
    let from = 0;
    for (;;) {
      const i = text.indexOf(word, from);
      if (i < 0) break;
      const before = text.slice(0, i).split("\n");
      out.push({
        path,
        line: before.length - 1,
        column: (before.at(-1) ?? "").length,
        start: i,
        end: i + word.length,
      });
      from = i + word.length;
    }
    return out;
  };

  test("replaces exactly the word's occurrences, leaves the rest and a dirty file, and one undo reverts a file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-fix-"));
    try {
      const a = join(dir, "a.txt");
      const b = join(dir, "b.txt");
      const dirty = join(dir, "dirty.txt");
      writeFileSync(a, `${word} kati ${word}\nthe stay ${word}\n`);
      writeFileSync(b, `kato ${word}\n`);
      writeFileSync(dirty, `${word}\n`);
      const uris = new Map([a, b, dirty].map((p) => [p, vscode.Uri.file(p)]));
      const texts = (p: string) => readFileSync(p, "utf8");
      const sites = [a, b, dirty].flatMap((p) => occurrencesIn(p, texts(p)));
      const found = {
        occurrences: sites,
        count: sites.length,
        perFile: new Map([a, b, dirty].map((p) => [p, occurrencesIn(p, texts(p)).length])),
      };
      const replacement = scriptFixOf(verdict);
      assert.strictEqual(replacement, "tay");
      // The file with unsaved edits is made dirty in the window first: it must be left alone.
      const dirtyDoc = await vscode.workspace.openTextDocument(uris.get(dirty) as vscode.Uri);
      const ed = await vscode.window.showTextDocument(dirtyDoc);
      await ed.edit((e) => e.insert(new vscode.Position(0, 0), "x"));
      assert.ok(dirtyDoc.isDirty);
      let shown: string[] = [];
      const outcome = await applyScriptFix(
        planFix(word, replacement as string, found),
        (p) => uris.get(p),
        async (items) => {
          shown = items.map((i) => i.label);
          return items;
        },
      );
      assert.deepStrictEqual(
        shown,
        ["a.txt:1:1", "a.txt:1:10", "a.txt:2:10", "b.txt:1:6"],
        "the preview lists the clean places by line and column",
      );
      assert.deepStrictEqual(outcome, { changed: 4, files: 2, skipped: 1, cancelled: false });
      // Left unsaved, as VS Code's refactors are: disk is untouched, the changed files are dirty, one undo reverts each.
      assert.strictEqual(texts(a), `${word} kati ${word}\nthe stay ${word}\n`);
      assert.strictEqual(texts(b), `kato ${word}\n`);
      assert.strictEqual(texts(dirty), `${word}\n`, "a file with unsaved edits is not touched");
      assert.ok(dirtyDoc.getText().includes(word), "nor in the window");
      const docA = await vscode.workspace.openTextDocument(uris.get(a) as vscode.Uri);
      const docB = await vscode.workspace.openTextDocument(uris.get(b) as vscode.Uri);
      assert.ok(docA.isDirty && docB.isDirty, "the changed files are left unsaved");
      assert.strictEqual(docA.getText(), "tay kati tay\nthe stay tay\n");
      assert.strictEqual(docB.getText(), "kato tay\n");
      for (const doc of [docA, docB]) {
        await vscode.window.showTextDocument(doc);
        await vscode.commands.executeCommand("undo");
        assert.ok(
          doc.getText().includes(word),
          `${doc.uri.path}: undo brings the old letters back`,
        );
      }
    } finally {
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
      await release(dir);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("nothing changes when the preview is closed or the text is no longer the word", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vern-fix-"));
    try {
      const a = join(dir, "a.txt");
      writeFileSync(a, `${word}\n`);
      const uri = vscode.Uri.file(a);
      const found = {
        occurrences: occurrencesIn(a, `${word}\n`),
        count: 1,
        perFile: new Map([[a, 1]]),
      };
      const closed = await applyScriptFix(
        planFix(word, "tay", found),
        () => uri,
        async () => undefined,
      );
      assert.deepStrictEqual(closed, { changed: 0, files: 0, skipped: 0, cancelled: true });
      // Moved since the scan: a file never opened before, whose text at the scanned place is no longer the word.
      const c = join(dir, "c.txt");
      writeFileSync(c, `kati ${word}\n`);
      const moved = await applyScriptFix(
        planFix(word, "tay", found),
        () => vscode.Uri.file(c),
        async (i) => i,
      );
      assert.deepStrictEqual(moved, { changed: 0, files: 0, skipped: 1, cancelled: false });
      assert.strictEqual(readFileSync(c, "utf8"), `kati ${word}\n`);
      // Typing while the preview is open: the file is dirty by then, so the place is skipped, not overwritten.
      const d = join(dir, "d.txt");
      writeFileSync(d, `${word}\n`);
      const dUri = vscode.Uri.file(d);
      const typed = await applyScriptFix(
        planFix(word, "tay", { ...found, occurrences: occurrencesIn(d, `${word}\n`) }),
        () => dUri,
        async (items) => {
          const e = new vscode.WorkspaceEdit();
          e.insert(dUri, new vscode.Position(0, 0), "x");
          await vscode.workspace.applyEdit(e);
          return items;
        },
      );
      assert.deepStrictEqual(typed, { changed: 0, files: 0, skipped: 1, cancelled: false });
      assert.strictEqual(
        (await vscode.workspace.openTextDocument(dUri)).getText(),
        `x${word}\n`,
        "the person's own edit stays",
      );
      const fw = await applyScriptFix(
        planFix(word, "tay", {
          ...found,
          occurrences: [
            { ...(found.occurrences[0] as (typeof found.occurrences)[number]), path: "x.fwdata" },
          ],
        }),
        () => vscode.Uri.file(join(dir, "x.fwdata")),
        async (i) => i,
      );
      assert.strictEqual(fw.changed, 0, "FieldWorks data is never written");
    } finally {
      await release(dir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
