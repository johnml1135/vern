import * as assert from "node:assert";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";

// Runs only in the `live` CI job (or by hand): the real pinned PanGloss on a COPY of the MIT conformance
// witness, which that job prepares with scripts/witness-copy.mjs (the one copy rule).
//   PANGLOSS_BIN=.../pangloss-linux-x64 VERN_TEST_FWDATA=<witness-copy.mjs output>
const bin = process.env.PANGLOSS_BIN;
const path = process.env.VERN_TEST_FWDATA;
// The witness's root `ga` (the same id as engine/test/live/live.test.ts).
const ROOT_GA = "949b5f1e-7bdb-4516-8559-fd35f7360972";

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(cond(), `timed out waiting for ${what}`);
}

suite("vern morpheme search on the witness", () => {
  test("a root search over the workspace files returns the real screen's answers and the page asks for its state over RPC", async function () {
    if (!bin || !path) return this.skip();
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();

    await vscode.workspace
      .getConfiguration("vern")
      .update("pangloss.path", bin, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand("vern.pickProject", { path });

    // Three malformed files are open in editors when the search reads the workspace.
    for (const n of ["edit", "close", "clear"]) {
      const u = (await vscode.workspace.findFiles(`notes/broken-${n}.xml`))[0];
      assert.ok(u);
      await vscode.window.showTextDocument(u, { preview: false });
    }

    // Open buffers stand in for disk, unsaved edits included: a capitalised word typed into the
    // open notes file is found at its place, under the surface form, without saving.
    const notes = (await vscode.workspace.findFiles("notes/witness.txt"))[0];
    assert.ok(notes);
    const doc = await vscode.workspace.openTextDocument(notes);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(notes, new vscode.Position(2, 0), "Ga\n");
    await vscode.workspace.applyEdit(edit);
    assert.ok(doc.isDirty);
    // The root `ga`, by id; the workspace holds test/workspace/notes/witness.txt and others.
    const state = await vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
      "vern.searchMorphemes",
      { query: `entry:${ROOT_GA}` },
    );
    assert.strictEqual(state?.status, "done", JSON.stringify(state?.error));
    // The answers are PanGloss's own: taga contains ga, tada and da do not.
    const taga = state.outcome?.hits.find((h) => h.wordform === "taga");
    assert.strictEqual(taga?.answer, "confirmed");
    assert.ok(
      taga?.analyses[0]?.morphs.some((m) => m.entryId.toLowerCase() === ROOT_GA),
      "an analysis of taga uses the root ga",
    );
    assert.ok(!state.outcome?.hits.some((h) => h.wordform === "tada" || h.wordform === "da"));
    assert.ok((state.outcome?.counts.no ?? 0) >= 2, "tada and da are ruled out");
    // Declared sources (#20): other/swahili.txt is mapped to `sw` by the workspace's
    // .pangloss/pangloss.config.json folder map, so its "taga" is not searched; other/declared.md
    // declares `languages: [en]` in its front matter, which beats that folder map.
    assert.deepStrictEqual(
      taga?.occurrences
        .map((o) => [o.path.replace(/\\/g, "/").split("/").pop(), o.line, o.column])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        ["declared.md", 4, 0],
        ["sample.ts", 0, 17],
        ["witness.txt", 0, 0],
      ],
    );
    assert.ok(
      !taga?.occurrences.some((o) => o.path.endsWith("swahili.txt")),
      "the folder map keeps the Swahili folder out",
    );
    // The one host function resolves the same sources for later features.
    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
    const none = { languages: undefined };
    assert.deepStrictEqual(
      await api.languages.resolve({ path: join(wsRoot, "other/x.txt"), text: "x" }, none),
      {
        languages: ["sw"],
        source: "folder",
      },
    );
    assert.deepStrictEqual(
      await api.languages.resolve({ path: join(wsRoot, "notes/x.txt"), text: "x" }, none),
      {
        languages: ["en"],
        source: "default",
      },
    );
    assert.deepStrictEqual(
      await api.languages.resolve(
        { path: join(wsRoot, "other/x.md"), text: "---\nlang: sw\n---\nx" },
        none,
      ),
      { languages: ["sw"], source: "file" },
    );
    assert.deepStrictEqual(
      await api.languages.resolve(
        { path: join(wsRoot, "other/x.md"), text: "x" },
        { languages: ["ar"] },
      ),
      { languages: ["ar"], source: "markup" },
    );
    assert.ok(!state.outcome?.hits.some((h) => h.wordform === "xqzvk"), "xqzvk cannot use it");
    assert.ok((state.outcome?.counts.no ?? 0) >= 1);

    const cap = state.outcome?.hits.find((h) => h.wordform === "Ga");
    assert.strictEqual(cap?.answer, "confirmed");
    assert.deepStrictEqual(
      cap?.occurrences.map((o) => [o.line, o.column]),
      [[2, 0]],
    );
    // The comment in src/sample.ts was found through the code extractor (its "taga" is in the
    // occurrences above), and its code is not.
    assert.ok(!state.outcome?.hits.some((h) => h.wordform === "unrelated"));

    // Extractor problems from the search: only for files open in an editor, from "vern extract",
    // as warnings or information. The unopened malformed file is not on the Problems panel (no
    // flood); the results name it instead.
    const edit1 = (await vscode.workspace.findFiles("notes/broken-edit.xml"))[0];
    const close1 = (await vscode.workspace.findFiles("notes/broken-close.xml"))[0];
    const clear1 = (await vscode.workspace.findFiles("notes/broken-clear.xml"))[0];
    const unopened = (await vscode.workspace.findFiles("notes/broken-unopened.xml"))[0];
    assert.ok(edit1 && close1 && clear1 && unopened);
    for (const u of [edit1, close1, clear1]) {
      const found = vscode.languages.getDiagnostics(u);
      assert.ok(found.length > 0, `extractor diagnostics shown for ${u.path}`);
      assert.ok(found.every((d) => d.source === "vern extract"));
      assert.ok(
        found.every(
          (d) =>
            d.severity === vscode.DiagnosticSeverity.Warning ||
            d.severity === vscode.DiagnosticSeverity.Information,
        ),
      );
    }
    assert.strictEqual(vscode.languages.getDiagnostics(unopened).length, 0, "no flood");
    assert.deepStrictEqual(
      state.outcome?.problemFiles.map((p) => p.replace(/\\/g, "/").split("/").pop()),
      ["broken-unopened.xml"],
    );

    // An edit clears its file's problems.
    await vscode.window.showTextDocument(edit1);
    const fix = new vscode.WorkspaceEdit();
    fix.insert(edit1, new vscode.Position(0, 0), " ");
    await vscode.workspace.applyEdit(fix);
    await until(() => vscode.languages.getDiagnostics(edit1).length === 0, "edit to clear");
    await vscode.commands.executeCommand("workbench.action.files.revert");

    // Closing the file clears them too.
    await vscode.window.showTextDocument(close1);
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    await until(() => vscode.languages.getDiagnostics(close1).length === 0, "close to clear");

    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand("workbench.action.files.revert");

    await until(() => api.rpcCalls.includes("search.current"), "the page to ask for its state");
    assert.strictEqual(api.searchState().status, "done");

    // A gloss nothing has is an error the page can show, not an empty result.
    const nonesuch = await vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
      "vern.searchMorphemes",
      { query: "nonesuch" },
    );
    assert.strictEqual(nonesuch?.status, "error");
    assert.strictEqual(nonesuch.error?.code, "no_match");
    // Every search starts with an empty Problems collection, so what the first one showed is gone.
    assert.strictEqual(
      vscode.languages.getDiagnostics(clear1).length,
      0,
      "cleared by the next search",
    );
  });
});
