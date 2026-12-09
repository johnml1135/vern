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
    rmSync(pangloss, { recursive: true, force: true });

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
      // No engine is loaded here: the name is the project name (PanGloss's lineage key, until ready
      // carries it) and the fingerprint is empty ("needs check"); no serve is started to find one.
      assert.strictEqual(doc.grammarName, "Demo");
      assert.strictEqual(doc.sourceGrammarFingerprint, "");

      await vscode.commands.executeCommand("vern.addRoot", { stem: "rumah", classId: NOUN });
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

      // An unknown class adds nothing.
      assert.strictEqual(
        await vscode.commands.executeCommand("vern.addRoot", { stem: "x", classId: "nope" }),
        undefined,
      );
      assert.strictEqual(JSON.parse(readFileSync(file, "utf8")).entries.length, 2);

      writeFileSync(file, "not json");
      assert.strictEqual(
        await vscode.commands.executeCommand("vern.addRoot", { stem: "y", classId: NOUN }),
        undefined,
      );
      assert.strictEqual(readFileSync(file, "utf8"), "not json");
    } finally {
      rmSync(pangloss, { recursive: true, force: true });
    }
  });
});
