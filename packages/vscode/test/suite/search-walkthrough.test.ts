import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exportSearch } from "@vern/engine";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { setSetting } from "./settings.ts";

// Not a test: the pictures of docs/walkthroughs/search-and-word-report.md, taken from the real extension on the
// public tam sample grammar (vern-sample.pin.json, scripts/fetch-sample.mjs) and the pinned PanGloss. It runs only
// when VERN_WALKTHROUGH_DIR is set, under a virtual display (never DISPLAY=:0), and shoots the whole X screen with
// ImageMagick `import`. The corpus is generated from the sample's own stems, so no private data is involved.
const outDir = process.env.VERN_WALKTHROUGH_DIR;
const bin = process.env.PANGLOSS_BIN;
const tam = process.env.VERN_TEST_TAM;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string, ms = 60_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond() && Date.now() < deadline) await sleep(200);
  assert.ok(cond(), `timed out waiting for ${what}`);
}
async function shoot(name: string): Promise<void> {
  await vscode.commands.executeCommand("notifications.clearAll");
  await sleep(1500);
  mkdirSync(outDir as string, { recursive: true });
  execFileSync("import", ["-window", "root", join(outDir as string, `${name}.png`)]);
}

suite("vern walkthrough pictures", () => {
  test("search and word report on the tam sample", async function () {
    if (!outDir || !bin || !tam) return this.skip();
    this.timeout(900_000);
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext, "extension is installed in the test host");
    const api = await ext.activate();
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath as string;

    const cfg = vscode.workspace.getConfiguration();
    const g = vscode.ConfigurationTarget.Global;
    await setSetting("pangloss.path", bin);
    await cfg.update("workbench.colorTheme", process.env.VERN_THEME ?? "Default Light Modern", g);
    await cfg.update("workbench.startupEditor", "none", g);
    await cfg.update("editor.minimap.enabled", false, g);
    await cfg.update("editor.fontSize", 15, g);
    await cfg.update("workbench.tips.enabled", false, g);
    await cfg.update("workbench.layoutControl.enabled", false, g);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    await vscode.commands.executeCommand("vern.pickProject", { path: tam });
    // Give Search the room: its view moves to the panel, which is made large, and the sidebar closes.
    await vscode.commands.executeCommand("vscode.moveViews", {
      viewIds: ["vern.searchView"],
      destinationId: "workbench.panel.markers",
    });
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    await vscode.commands.executeCommand("vern.searchView.focus");
    await vscode.commands.executeCommand("workbench.action.toggleMaximizedPanel");
    await sleep(2000);
    if (process.env.VERN_LAYOUT_ONLY) return shoot("layout");

    // A corpus of tens of thousands of words from the sample's own stems: 100 words a file, 30 files a chapter.
    const ix = api.getIndex();
    assert.ok(ix, "the tam project is indexed");
    const stems = [
      ...new Set(
        ix
          .entryIds()
          .flatMap((id) => Object.values(ix.entry(id)?.lexemeForm ?? {}))
          .filter((f) => /^[஀-௿]+$/.test(f)),
      ),
    ];
    const endings = ["கிறான்", "கிறார்கள்", "ான்", "ார்கள்", "த", "ினான்", "வான்", "ுகிறேன்", "ும்", "ாள்"];
    const words = stems.flatMap((s) => endings.map((e) => s + e));
    const corpus = join(folder, "tam-corpus");
    rmSync(corpus, { recursive: true, force: true });
    try {
      for (let i = 0, n = 0; i < words.length; i += 100, n++) {
        const dir = join(corpus, `chapter-${Math.floor(n / 30) + 1}`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `text-${n}.txt`), `${words.slice(i, i + 100).join(" ")}\n`);
      }
      await vscode.commands.executeCommand("vern.words.refresh");
      assert.ok(words.length > 20_000, `a corpus of tens of thousands of words (${words.length})`);

      // 1. A common suffix: thousands of survivors, so the parse takes minutes. Shoot while it parses, then done.
      const parsing = vscode.commands.executeCommand<ReturnType<VernApi["searchState"]>>(
        "vern.searchMorphemes",
        { query: "3SG.M.RAT" },
      );
      await until(
        () =>
          (api.searchState().progress?.confirming?.done ?? 0) > 400 &&
          (api.searchState().outcome?.counts.confirmed ?? 0) > 20,
        `hits to show while the survivors are parsed (${JSON.stringify(api.searchState().progress)})`,
        300_000,
      );
      await sleep(2500);
      const mid = api.searchState();
      assert.strictEqual(mid.status, "running");
      assert.ok((mid.outcome?.hits.length ?? 0) > 0, "hits are listed while parsing");
      await shoot("search-parsing");
      const state = await parsing;
      assert.strictEqual(state?.status, "done", JSON.stringify(state?.error));
      await sleep(3000);
      await shoot("search-done");

      // 2. The export: the listed hits as TSV, opened in an editor.
      const outcome = state.outcome;
      assert.ok(outcome);
      const tsv = join(folder, "tam-corpus", "suffix-hits.tsv");
      writeFileSync(tsv, exportSearch(outcome, "tsv"));
      await vscode.commands.executeCommand("workbench.action.closePanel");
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(tsv));
      await vscode.window.showTextDocument(doc);
      await sleep(2000);
      await shoot("export-tsv");
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");

      // 3. The word report over one chapter: coverage and provenance first.
      const report = await vscode.commands.executeCommand<string>("vern.wordReport", {
        scope: { kind: "folder", fsPath: join(corpus, "chapter-1") },
        morpheme: "",
      });
      assert.ok(report?.includes("## Provenance"), "the report has a Provenance section");
      await sleep(2500);
      await shoot("word-report");
    } finally {
      rmSync(corpus, { recursive: true, force: true });
    }
  });
});
