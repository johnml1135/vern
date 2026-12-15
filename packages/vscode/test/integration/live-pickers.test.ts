import * as assert from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyseGloss, glossBlocks, parse, serialize } from "@vern/fwmd";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { linkMarkupOf, wireAnalyses } from "../../src/features/fwmd-pickers.ts";
import { projectOf } from "../../src/features/guide-source.ts";
import { takeScreenshot } from "../suite/screenshot.ts";
import { setSetting } from "../suite/settings.ts";
import { openLive, WebviewDriver } from "../suite/webview-driver.ts";

// #274, first slice of #263: the live Guide editor's link picker and interlinear picker on the sample's own
// 1,650-line Guide, with the pinned PanGloss and the public tam sample. A person's clicks and keys reach the real
// webview over the DevTools protocol; the test reads the document back and checks that the edit is canonical fwmd
// (parse then serialize gives the same text) and that the gloss it wrote is aligned. Pictures: docs/walkthroughs/live-pickers.md.
const manifestPath = process.env.VERN_INTEGRATION_MANIFEST;
const bin = process.env.PANGLOSS_BIN;
const manifest:
  | { workspace: string; project: string; guide: string; entries: { root: string } }
  | undefined = manifestPath ? JSON.parse(readFileSync(manifestPath, "utf8")) : undefined;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 30_000) {
  const deadline = Date.now() + ms;
  while (!(await cond()) && Date.now() < deadline) await sleep(100);
  assert.ok(await cond(), `timed out waiting for ${what}`);
}

suite("vern live editor pickers on the sample Guide (#274)", () => {
  test("a link and a gloss are picked with no markup typed, and the file stays canonical fwmd", async function () {
    this.timeout(600_000);
    if (!manifest || !bin) {
      if (process.env.CI) assert.fail("VERN_INTEGRATION_MANIFEST and PANGLOSS_BIN are not set");
      return this.skip();
    }
    const m = manifest;
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    if (!api.getIndex()) {
      await setSetting("pangloss.path", bin);
      await vscode.commands.executeCommand("vern.pickProject", { path: m.project });
    }
    const index = api.getIndex();
    assert.ok(index, "the sample project index is open");
    const project = projectOf(index);

    const dir = join(m.workspace, "guide-pickers");
    mkdirSync(dir, { recursive: true });
    try {
      const original = readFileSync(join(m.workspace, m.guide), "utf8");
      const lines = original.split("\n").length;
      assert.ok(lines >= 1600, `the sample Guide has ${lines} lines`);
      assert.strictEqual(
        serialize(parse(original)),
        original,
        "the sample Guide is lossless to start",
      );
      const word = "சென்றான்";
      const text = `${original.trimEnd()}\n\n## Picked by hand\n\n\`\`\`{.gloss #picked}\n\\tx-ta  ${word}\n\\ft-en  he went\n\`\`\`\n\nSee `;
      const file = join(mkdtempSync(join(dir, "g-")), "picked.fw.md");
      writeFileSync(file, text);

      // What the engine says about the word, as the picker will list it (the same analyses the hover shows).
      await vscode.commands.executeCommand("vern.showAnalysis", { word });
      await until(() => api.lastAnalysis()?.word === word, "the analysis", 90_000);
      const last = api.lastAnalysis();
      assert.ok(last);
      const expected = wireAnalyses(last, index.ws(), index)[0];
      assert.ok(expected, "the word has an analysis to pick");

      const driver = await WebviewDriver.connect();
      try {
        const live = await openLive(driver, vscode.Uri.file(file));
        const kb = driver.page.keyboard;
        const button = (name: string) =>
          live.frame.locator(".cm-fw-toolbar button", { hasText: name });
        const docText = () => live.doc.getText();

        // 1. Morphemes and glosses: caret in the \tx word of the gloss at the end, pick the first analysis.
        // The real Guide keeps re-measuring while its blocks draw, so Playwright never sees it "stable": click anyway.
        const hit = (l: ReturnType<typeof live.frame.locator>) =>
          l.click({ force: true, timeout: 60_000 });
        await sleep(3000);
        // The way a Problems click lands in the live editor (#273): the page puts the caret in the \tx word and shows its source.
        const txLine = text.split("\n").findIndex((l) => l.startsWith("\\tx-ta"));
        assert.ok(txLine > 0);
        const txLen = (text.split("\n")[txLine] ?? "").length;
        const range = new vscode.Range(txLine, txLen - 1, txLine, txLen);
        const marks = vscode.languages.createDiagnosticCollection("vern-test-pickers");
        marks.set(vscode.Uri.file(file), [
          new vscode.Diagnostic(range, "a finding", vscode.DiagnosticSeverity.Warning),
        ]);
        await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(file), {
          selection: range,
        });
        marks.dispose();
        const txSource = live.frame.locator(".cm-line", { hasText: "\\tx-ta" }).first();
        const shown = (ms: number) =>
          txSource.waitFor({ state: "visible", timeout: ms }).then(
            () => true,
            () => false,
          );
        if (!(await shown(20_000))) {
          // The reveal did not land: bring the gloss into view and click its card, which puts the caret in it.
          const card = live.frame.locator(".cm-fw-block-gloss").last();
          await card.scrollIntoViewIfNeeded().catch(() => undefined);
          await hit(card);
        }
        if (!(await shown(20_000))) {
          // Last way: the page's own search selects a match, and a selected match shows its source.
          await hit(live.frame.locator(".cm-content"));
          await kb.press("Control+F");
          await kb.type("\\tx-ta");
          await kb.press("Enter");
          await kb.press("Escape");
        }
        if (!(await shown(20_000))) {
          await takeScreenshot("live-pick-debug", { theme: "light", settleMs: 500 });
          assert.fail(
            `the \\tx line never showed its source; the page shows ${(await live.contentText()).slice(-400)}`,
          );
        }
        await sleep(1000);
        await hit(button("Morphemes"));
        await live.frame.locator(".cm-fw-picker-item").first().waitFor({ timeout: 60_000 });
        await takeScreenshot("live-pick-morphemes", { theme: "both", settleMs: 1200 });
        // A click, not Enter: the theme switch for the picture may have moved the focus out of the page.
        await hit(live.frame.locator(".cm-fw-picker-item").first());
        await until(() => docText().includes("\\mb-ta"), "the \\mb line in the document");
        const after = docText();
        assert.ok(after.includes(expected.tiers.mb), `\\mb has ${expected.tiers.mb}`);
        assert.ok(after.includes(expected.tiers.ge), `\\ge has ${expected.tiers.ge}`);
        const gloss = glossBlocks(parse(after)).find((g) => g.gloss.id === "picked")?.gloss;
        assert.ok(gloss, "the picked gloss is still a gloss block");
        assert.ok(
          analyseGloss(gloss, { vernacular: "ta", analysis: "en" }).alignment,
          "the gloss tiers are aligned",
        );
        assert.strictEqual(
          serialize(parse(after)),
          after,
          "the Guide stays lossless after the pick",
        );

        // 2. Link: caret at the end of the last paragraph, pick a lexicon entry, then change it to another one.
        await hit(live.frame.locator(".cm-content"));
        await kb.press("Control+End");
        await hit(button("Link"));
        const input = live.frame.locator(".cm-fw-picker input");
        await input.fill(m.entries.root);
        const items = live.frame.locator(".cm-fw-picker-item");
        await items.first().waitFor({ timeout: 30_000 });
        await sleep(600);
        const first = await items.first().getAttribute("data-key");
        assert.ok(first, "the picker lists an item");
        await takeScreenshot("live-pick-link", { theme: "both", settleMs: 1200 });
        await hit(items.first());
        const markup = linkMarkupOf(index, project, first);
        assert.ok(markup, "the writer has the link text");
        await until(() => docText().endsWith(`See ${markup}`), "the link in the document");
        assert.strictEqual(serialize(parse(docText())), docText(), "lossless after the link");

        // Change it: with the caret in the link the picker replaces it.
        await hit(button("Link"));
        await live.frame.locator(".cm-fw-picker input").fill("");
        await items.nth(1).waitFor({ timeout: 30_000 });
        await sleep(600);
        const second = await items.nth(1).getAttribute("data-key");
        assert.ok(second && second !== first);
        await hit(items.nth(1));
        const other = linkMarkupOf(index, project, second);
        assert.ok(other);
        await until(() => docText().endsWith(`See ${other}`), "the changed link in the document");
        assert.ok(!docText().includes(markup), "the old link is gone");
        assert.strictEqual(serialize(parse(docText())), docText(), "lossless after the change");
        await takeScreenshot("live-pick-result", { theme: "both", settleMs: 1200 });
      } finally {
        await driver.close();
      }
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
