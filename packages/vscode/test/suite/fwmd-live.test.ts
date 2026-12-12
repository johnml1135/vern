import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { setSetting } from "./settings.ts";

// Not a test: the measurements and screenshots of the #237 prototype A assessment (decorations in the text editor).
// Runs only when VERN_FWMD_LIVE_DIR (output) and VERN_FWMD_LIVE_FILE (a `.fw.md` Guide) are set, under xvfb, with
// ImageMagick `import` on PATH. Nothing is written to a project and the Guide is read, never changed (edits are in memory).
const outDir = process.env.VERN_FWMD_LIVE_DIR;
const guidePath = process.env.VERN_FWMD_LIVE_FILE;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const g = vscode.ConfigurationTarget.Global;

async function shoot(name: string): Promise<void> {
  await vscode.commands.executeCommand("notifications.clearAll");
  await sleep(1200);
  mkdirSync(outDir as string, { recursive: true });
  execFileSync("import", ["-window", "root", join(outDir as string, `${name}.png`)]);
}

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;
const p95 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)] ?? 0;
const round = (n: number) => Math.round(n * 1000) / 1000;

const lineOf = (text: string, needle: string, from = 0): number => {
  const i = text.indexOf(needle, text.split("\n").slice(0, from).join("\n").length);
  assert.ok(i >= 0, `${needle} in the Guide`);
  return text.slice(0, i).split("\n").length - 1;
};

interface Stats {
  scanMs: number[];
  applyMs: number[];
  scans: number;
  applies: number;
  items: Record<string, number>;
}
const stats = () => vscode.commands.executeCommand<Stats>("vern.fwmdLive.stats") as Thenable<Stats>;

suite("vern fwmd live preview, prototype A", () => {
  test("measure and shoot", async function () {
    if (!outDir || !guidePath) return this.skip();
    this.timeout(900_000);
    const results: Record<string, unknown> = {};
    const ext = vscode.extensions.getExtension("johnml1135.vern");
    assert.ok(ext);
    await ext.activate();

    const cfg = vscode.workspace.getConfiguration();
    await cfg.update("workbench.colorTheme", "Default Dark Modern", g);
    await cfg.update("workbench.startupEditor", "none", g);
    await cfg.update("editor.minimap.enabled", false, g);
    await cfg.update("editor.fontSize", 15, g);
    await cfg.update("editor.lineHeight", 26, g);
    await cfg.update("editor.wordWrap", "off", g);
    await cfg.update("workbench.tips.enabled", false, g);
    await cfg.update("workbench.layoutControl.enabled", false, g);
    await cfg.update("workbench.activityBar.location", "hidden", g);
    await cfg.update("window.commandCenter", false, g);
    await cfg.update("breadcrumbs.enabled", false, g);
    await cfg.update("editor.renderWhitespace", "none", g);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
    await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
    await vscode.commands.executeCommand("workbench.action.closePanel");

    // The Guide is copied so an in-memory edit can never reach the original.
    const dir = mkdtempSync(join(tmpdir(), "vern-fwmd-live-"));
    const file = join(dir, "guide-tam.fw.md");
    copyFileSync(guidePath, file);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    assert.strictEqual(doc.languageId, "fwmd");
    const text = doc.getText();
    const editor = await vscode.window.showTextDocument(doc);
    const last = doc.lineCount - 1;
    const away = new vscode.Selection(last, 0, last, 0);
    const reveal = async (line: number) => {
      editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.AtTop);
      await sleep(900);
    };
    const place = async (s: vscode.Selection) => {
      editor.selection = s;
      await sleep(500);
    };

    const headLine = lineOf(text, "### How it works"); // first heading
    const firstVern = lineOf(text, "Other forms:");
    const interl = lineOf(text, "::: {.interlinear}");
    const interl2 = lineOf(text, "::: {.interlinear}", interl + 2);
    const queryLine = lineOf(text, "```motif-query");
    const methodLine = lineOf(text, "[Method.]{bold=on}");
    results.lines = {
      headLine,
      firstVern,
      interl,
      interl2,
      queryLine,
      methodLine,
      total: doc.lineCount,
    };

    // 0. Baseline, live preview off.
    await place(away);
    await reveal(0);
    await shoot("00-off-top");
    await reveal(interl - 6);
    await shoot("01-off-interlinear");
    await reveal(queryLine - 8);
    await shoot("02-off-query");

    // 1. On, cursor away from the screen: everything rendered.
    await setSetting("fwmdLive.enabled", true);
    await sleep(800);
    const s1 = await stats();
    results.firstScan = { scanMs: s1.scanMs, applyMs: s1.applyMs, items: s1.items };
    await reveal(0);
    await shoot("10-on-top");
    await reveal(interl - 6);
    await shoot("11-on-interlinear");
    await reveal(queryLine - 8);
    await shoot("12-on-query");

    // 2. Cursor on a line: that line (and an interlinear block it is in) is raw.
    await reveal(interl - 6);
    await place(new vscode.Selection(methodLine, 0, methodLine, 0));
    await reveal(methodLine - 4);
    await shoot("20-cursor-on-bold-paragraph");
    await place(new vscode.Selection(interl + 2, 3, interl + 2, 3));
    await reveal(interl - 6);
    await shoot("21-cursor-in-interlinear-block");
    await place(new vscode.Selection(headLine, 4, headLine, 4));
    await reveal(headLine - 6);
    await shoot("22-cursor-on-heading");
    await place(new vscode.Selection(queryLine + 1, 2, queryLine + 1, 2));
    await reveal(queryLine - 8);
    await shoot("23-cursor-in-query-fence");

    // 3. A selection across several lines shows all of them raw while it lasts.
    await place(new vscode.Selection(methodLine - 4, 0, methodLine + 3, 5));
    await reveal(methodLine - 6);
    await shoot("30-multi-line-selection");

    // 4. The four ways to hide syntax, same paragraph.
    await place(away);
    for (const mode of ["collapse", "display", "invisible", "dim"]) {
      await setSetting("fwmdLive.hide", mode);
      await sleep(600);
      await reveal(firstVern - 2);
      await shoot(`40-hide-${mode}`);
    }
    await setSetting("fwmdLive.hide", "collapse");

    // 5. Word wrap: Monaco wraps on the raw text width.
    await cfg.update("editor.wordWrap", "on", g);
    await sleep(600);
    await reveal(methodLine - 4);
    await shoot("50-wrap-on-rendered");
    await setSetting("fwmdLive.enabled", false);
    await sleep(600);
    await reveal(methodLine - 4);
    await shoot("51-wrap-on-raw");
    await setSetting("fwmdLive.enabled", true);
    await cfg.update("editor.wordWrap", "off", g);
    await sleep(600);

    // 6. Copy, find, undo, diagnostics, a second decoration over the same ranges.
    await place(new vscode.Selection(methodLine, 0, methodLine + 1, 0));
    await vscode.commands.executeCommand("editor.action.clipboardCopyAction");
    const copied = await vscode.env.clipboard.readText();
    results.copyIsRaw = copied.includes("[Method.]{bold=on}");
    results.copySample = copied.slice(0, 60);
    await place(away);
    await vscode.commands.executeCommand("editor.actions.findWithArgs", {
      searchString: "bold=on",
      isRegex: false,
    });
    await sleep(900);
    await reveal(methodLine - 4);
    await shoot("60-find-hidden-text");
    await vscode.commands.executeCommand("closeFindWidget");
    editor.selection = away;

    const diags = vscode.languages.createDiagnosticCollection("fwmd-live-spike");
    const vernWord = (text.split("\n")[firstVern] ?? "").indexOf("[அலைகளைஉயர]{.v}");
    diags.set(doc.uri, [
      new vscode.Diagnostic(
        new vscode.Range(firstVern, vernWord + 1, firstVern, vernWord + 1 + "அலைகளைஉயர".length),
        "spike: word inside a vernacular span (what a spell squiggle covers)",
        vscode.DiagnosticSeverity.Warning,
      ),
      new vscode.Diagnostic(
        new vscode.Range(methodLine, 0, methodLine, 40),
        "spike: range that includes hidden syntax",
        vscode.DiagnosticSeverity.Error,
      ),
    ]);
    await reveal(firstVern - 2);
    await sleep(800);
    await shoot("61-diagnostics-over-rendered");
    diags.dispose();

    // 7. Undo: an edit, then undo, leaves the text and the drawing right.
    const before = doc.getText();
    const appliesBefore = (await stats()).applies;
    await editor.edit((b) => b.insert(new vscode.Position(headLine, 0), "x"));
    await vscode.commands.executeCommand("undo");
    results.undoRestoresText = doc.getText() === before;
    results.undoRedrew = (await stats()).applies > appliesBefore;

    // 8. Cost: scan and apply per edit, and per cursor move, on the 1,647-line Guide.
    const N = 200;
    const t0 = Date.now();
    const typed: number[] = [];
    await place(new vscode.Selection(headLine, 0, headLine, 0));
    const sBase = await stats();
    for (let i = 0; i < N; i++) {
      const t = performance.now();
      await editor.edit((b) => b.insert(new vscode.Position(methodLine + 2, 0), "a"));
      typed.push(performance.now() - t);
    }
    const sEdit = await stats();
    results.editOn = {
      n: N,
      roundTripMedianMs: round(median(typed)),
      roundTripP95Ms: round(p95(typed)),
      scanMedianMs: round(median(sEdit.scanMs.slice(-N))),
      scanP95Ms: round(p95(sEdit.scanMs.slice(-N))),
      applyMedianMs: round(median(sEdit.applyMs.slice(-N))),
      applyP95Ms: round(p95(sEdit.applyMs.slice(-N))),
      scansDuring: sEdit.scans - sBase.scans,
    };
    for (let i = 0; i < N; i++) await vscode.commands.executeCommand("undo");

    const moves: number[] = [];
    await place(new vscode.Selection(methodLine, 0, methodLine, 0));
    const mBase = await stats();
    for (let i = 0; i < N; i++) {
      const t = performance.now();
      await vscode.commands.executeCommand("cursorMove", {
        to: i % 2 ? "up" : "down",
        by: "line",
        value: 1,
      });
      moves.push(performance.now() - t);
    }
    const mEnd = await stats();
    results.cursorMoveOn = {
      n: N,
      roundTripMedianMs: round(median(moves)),
      roundTripP95Ms: round(p95(moves)),
      applyMedianMs: round(median(mEnd.applyMs.slice(-N))),
      applyP95Ms: round(p95(mEnd.applyMs.slice(-N))),
      applies: mEnd.applies - mBase.applies,
    };

    await setSetting("fwmdLive.enabled", false);
    await sleep(500);
    const offTyped: number[] = [];
    await place(new vscode.Selection(headLine, 0, headLine, 0));
    for (let i = 0; i < N; i++) {
      const t = performance.now();
      await editor.edit((b) => b.insert(new vscode.Position(methodLine + 2, 0), "a"));
      offTyped.push(performance.now() - t);
    }
    results.editOff = {
      n: N,
      roundTripMedianMs: round(median(offTyped)),
      roundTripP95Ms: round(p95(offTyped)),
    };
    for (let i = 0; i < N; i++) await vscode.commands.executeCommand("undo");
    const offMoves: number[] = [];
    await place(new vscode.Selection(methodLine, 0, methodLine, 0));
    for (let i = 0; i < N; i++) {
      const t = performance.now();
      await vscode.commands.executeCommand("cursorMove", {
        to: i % 2 ? "up" : "down",
        by: "line",
        value: 1,
      });
      offMoves.push(performance.now() - t);
    }
    results.cursorMoveOff = {
      n: N,
      roundTripMedianMs: round(median(offMoves)),
      roundTripP95Ms: round(p95(offMoves)),
    };
    results.wallSeconds = round((Date.now() - t0) / 1000);

    // 9. A diff: decorations also draw in a diff editor, hiding what changed.
    await setSetting("fwmdLive.enabled", true);
    const changed = join(dir, "guide-tam-changed.fw.md");
    writeFileSync(
      changed,
      text
        .replace("[Method.]{bold=on}", "[Method.]{italic=on}")
        .replace("[Corpus.]{bold=on}", "[Corpus.]{.v}"),
    );
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand(
      "vscode.diff",
      vscode.Uri.file(file),
      vscode.Uri.file(changed),
      "guide vs changed",
    );
    await sleep(1500);
    await shoot("70-diff-editor");

    // 10. A multi-word interlinear example (fwmd's own mixed-scripts test Guide), rendered and raw.
    const mixed = process.env.VERN_FWMD_LIVE_MIXED;
    if (mixed) {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      const md = await vscode.workspace.openTextDocument(vscode.Uri.file(mixed));
      const me = await vscode.window.showTextDocument(md);
      me.selection = new vscode.Selection(md.lineCount - 1, 0, md.lineCount - 1, 0);
      await setSetting("fwmdLive.enabled", false);
      await sleep(600);
      await shoot("80-mixed-off");
      await setSetting("fwmdLive.enabled", true);
      await sleep(800);
      await shoot("81-mixed-on");
    }

    writeFileSync(join(outDir, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
    await setSetting("fwmdLive.enabled", false);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    assert.ok(readFileSync(guidePath, "utf8") === text, "the original Guide was not touched");
  });
});
