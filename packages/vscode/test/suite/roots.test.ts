import * as assert from "node:assert";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

// dist/test/roots.test.cjs -> repo root
const root = resolve(__dirname, "../../../..");
const demo = join(root, "packages/fieldworks/test/fixtures/Demo");
const NOUN = "10000000-0000-0000-0000-000000000001";

suite("vern roots", () => {
  test("Add a Root writes .pangloss/roots.<vern>.json in the workspace, appends, and leaves a corrupt file alone", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const wsFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    assert.ok(wsFolder, "the test host opens a workspace folder");
    const pangloss = join(wsFolder, ".pangloss");
    const file = join(pangloss, "roots.xx.json");
    rmSync(file, { force: true });

    try {
      const dir = mkdtempSync(join(tmpdir(), "vern-roots-it-"));
      mkdirSync(join(dir, "Demo"));
      cpSync(join(demo, "WritingSystemStore"), join(dir, "Demo", "WritingSystemStore"), {
        recursive: true,
      });
      const fwdata = join(dir, "Demo", "Demo.fwdata");
      cpSync(join(demo, "Demo.fwdata.xml"), fwdata);
      await vscode.commands.executeCommand("vern.pickProject", { path: fwdata });
      assert.ok(api.getIndex());

      const first = await vscode.commands.executeCommand<{ stem: string }>("vern.addRoot", {
        stem: "kitab",
        gloss: "book",
        classId: NOUN,
      });
      assert.strictEqual(first?.stem, "kitab");
      const doc = JSON.parse(readFileSync(file, "utf8"));
      assert.strictEqual(doc.entries.length, 1);
      assert.strictEqual(doc.entries[0].stem, "kitab");
      assert.strictEqual(doc.entries[0].gloss, "book");
      assert.strictEqual(doc.signatures[0].pos.id, NOUN);

      await vscode.commands.executeCommand("vern.addRoot", { stem: "rumah", classId: NOUN });
      assert.strictEqual(JSON.parse(readFileSync(file, "utf8")).entries.length, 2);

      // The same stem and class again is not written twice.
      const again = await vscode.commands.executeCommand<{ stem: string }>("vern.addRoot", {
        stem: "kitab",
        classId: NOUN,
      });
      assert.strictEqual(again?.stem, "kitab");
      assert.strictEqual(JSON.parse(readFileSync(file, "utf8")).entries.length, 2);

      // The report: both roots use a part of speech the project has; nothing claims they are usable.
      const report = await vscode.commands.executeCommand<{
        inProject: number;
        notInProject: unknown[];
        unchecked: number;
      }>("vern.checkRoots");
      assert.deepStrictEqual(
        [report?.inProject, report?.notInProject.length, report?.unchecked],
        [2, 0, 0],
      );

      // A Words row of another project adds nothing to the chosen project's roots (#525); a row of the chosen one does,
      // through the Words view's own command.
      assert.strictEqual(
        await vscode.commands.executeCommand("vern.addRoot", {
          stem: "elsewhere",
          classId: NOUN,
          project: join(dir, "Other", "Other.fwdata"),
        }),
        undefined,
      );
      assert.strictEqual(JSON.parse(readFileSync(file, "utf8")).entries.length, 2);
      const row = {
        word: "meja",
        count: 1,
        files: 1,
        verdict: { class: "unknown", bucket: "unknown" },
      };
      const added = vscode.commands.executeCommand("vern.words.addRoot", {
        kind: "word",
        project: fwdata,
        group: "unknown",
        row,
      });
      // The class picker opens (no class is passed): take the first part of speech, then press Enter on optional gloss.
      await new Promise((r) => setTimeout(r, 1500));
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await new Promise((r) => setTimeout(r, 1000));
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await added;
      assert.deepStrictEqual(
        JSON.parse(readFileSync(file, "utf8"))
          .entries.map((e: { stem: string }) => e.stem)
          .sort(),
        ["kitab", "meja", "rumah"],
      );

      // An unknown class adds nothing.
      assert.strictEqual(
        await vscode.commands.executeCommand("vern.addRoot", { stem: "x", classId: "nope" }),
        undefined,
      );
      assert.strictEqual(JSON.parse(readFileSync(file, "utf8")).entries.length, 3);

      writeFileSync(file, "not json");
      assert.strictEqual(
        await vscode.commands.executeCommand("vern.addRoot", { stem: "y", classId: NOUN }),
        undefined,
      );
      assert.strictEqual(readFileSync(file, "utf8"), "not json");
    } finally {
      // Only the file this test wrote: `.pangloss/pangloss.config.json` beside it is tracked (#269).
      rmSync(file, { force: true });
    }
  });
});
