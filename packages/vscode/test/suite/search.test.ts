import * as assert from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { fwdata, ID } from "./indonesian-fixture.ts";

const root = resolve(__dirname, "../../../..");
const fakePangloss = join(root, "packages/engine/src/fake-pangloss.ts");
const transcript = join(root, "packages/engine/test/fixtures/indonesian.transcript.jsonl");

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  assert.ok(cond(), `timed out waiting for ${what}`);
}

suite("vern morpheme search", () => {
  test("a gloss search over the workspace files confirms membaca and the page asks for its state over RPC", async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();

    // A COPY of a project. The stand-in binary is a proxy over the transcript replay: it adds `screen` to
    // the ready capabilities and answers `screen` requests itself, as PanGloss's serve op does (rows built
    // from the words sent: maybe for membaca, bacaan and baca, no for the rest), and forwards everything else.
    const dir = mkdtempSync(join(tmpdir(), "vern-search-"));
    mkdirSync(join(dir, "Indo"));
    const path = join(dir, "Indo", "Indo.fwdata");
    writeFileSync(path, fwdata);
    const proxy = join(dir, "proxy.cjs");
    writeFileSync(
      proxy,
      `const { spawn } = require("child_process");
const readline = require("readline");
const child = spawn(process.execPath, [${JSON.stringify(fakePangloss)}, ${JSON.stringify(transcript)}], {
  stdio: ["pipe", "pipe", "inherit"],
});
const maybe = new Set(["membaca", "bacaan", "baca"]);
readline.createInterface({ input: child.stdout }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.type === "ready") m.capabilities = [...m.capabilities, "screen"];
  console.log(JSON.stringify(m));
});
readline.createInterface({ input: process.stdin }).on("line", (l) => {
  const r = JSON.parse(l);
  if (r.op !== "screen") return void child.stdin.write(l + "\\n");
  const name = r.queries[0].name;
  console.log(JSON.stringify({
    id: r.id, type: "result", op: "screen", build: { status: "built" },
    queries: { [name]: { status: "followed", members: r.queries[0].objects.map((o) => ({ kind: o.kind, id: o.id, status: "followed", matched: 1 })) } },
    rows: r.words.map((w, index) => ({ index, wordform: w, queries: { [name]: maybe.has(w) ? "maybe" : "no" } })),
  }));
});
process.stdin.on("end", () => child.stdin.end());
child.on("exit", (c) => process.exit(c ?? 0));
`,
    );
    const bin = join(dir, "pangloss");
    writeFileSync(bin, `#!/bin/sh\n[ "$1" = "--describe" ] && exit 0\nexec node "${proxy}"\n`);
    chmodSync(bin, 0o755);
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
    // open notes file is found at its place, under the surface form, without saving. (The stand-in
    // serve replays each recorded parse once, so this is the one search that confirms membaca.)
    const notes = (await vscode.workspace.findFiles("notes/indonesian.txt"))[0];
    assert.ok(notes);
    const doc = await vscode.workspace.openTextDocument(notes);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(notes, new vscode.Position(2, 0), "Membaca\n");
    await vscode.workspace.applyEdit(edit);
    assert.ok(doc.isDirty);
    // "read" is the gloss of baca; the workspace holds test/workspace/notes/indonesian.txt.
    const state = await vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
      "vern.searchMorphemes",
      { query: "read" },
    );
    assert.strictEqual(state?.status, "done", JSON.stringify(state?.error));
    assert.deepStrictEqual(state.outcome?.resolved, [
      { token: "read", kind: "gloss", entries: 1, msas: 1 },
    ]);
    const membaca = state.outcome?.hits.find((h) => h.wordform === "membaca");
    assert.strictEqual(membaca?.answer, "confirmed");
    assert.strictEqual(membaca?.analyses[0]?.morphs[1]?.entryId, ID.bacaEntry);
    // Declared sources (#20): other/english.txt is mapped to `en` by the workspace's
    // .pangloss/pangloss.config.json folder map, so its "membaca" is not searched; other/indonesian.md
    // declares `languages: [id]` in its front matter, which beats that folder map.
    assert.deepStrictEqual(
      membaca?.occurrences
        .map((o) => [o.path.replace(/\\/g, "/").split("/").pop(), o.line, o.column])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        ["indonesian.md", 4, 0],
        ["indonesian.txt", 0, 0],
      ],
    );
    assert.ok(
      !membaca?.occurrences.some((o) => o.path.endsWith("english.txt")),
      "the folder map keeps the English folder out",
    );
    // The one host function resolves the same sources for later features.
    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
    const none = { languages: undefined };
    assert.deepStrictEqual(
      await api.languages.resolve({ path: join(wsRoot, "other/x.txt"), text: "x" }, none),
      {
        languages: ["en"],
        source: "folder",
      },
    );
    assert.deepStrictEqual(
      await api.languages.resolve({ path: join(wsRoot, "notes/x.txt"), text: "x" }, none),
      {
        languages: ["id"],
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

    const cap = state.outcome?.hits.find((h) => h.wordform === "Membaca");
    assert.strictEqual(cap?.answer, "confirmed");
    assert.strictEqual(cap?.via, "lowercase");
    assert.deepStrictEqual(
      cap?.occurrences.map((o) => [o.line, o.column]),
      [[2, 0]],
    );
    // A comment in a .ts file is searched through the code extractor, and its code is not.
    const bacaan = state.outcome?.hits.find((h) => h.wordform === "bacaan");
    assert.ok(bacaan, "bacaan in src/sample.ts's comment is found");
    assert.deepStrictEqual(
      bacaan.occurrences
        .filter((o) => o.path.replace(/\\/g, "/").endsWith("src/sample.ts"))
        .map((o) => [o.line, o.column]),
      [[0, 17]],
    );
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
