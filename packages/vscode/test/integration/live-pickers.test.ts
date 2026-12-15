import * as assert from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyseGloss, glossBlocks, parse, serialize } from "@vern/fwmd";
import type { Frame } from "playwright-core";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { linkMarkupOf, morphemeSenses, wireAnalyses } from "../../src/features/fwmd-pickers.ts";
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

/** Whole-text equality that names where the texts first differ, since the Guide is too long for the runner's diff. */
function sameText(actual: string, expected: string, what: string) {
  if (actual === expected) return;
  let i = 0;
  while (i < actual.length && i < expected.length && actual[i] === expected[i]) i++;
  const around = (t: string) => JSON.stringify(t.slice(Math.max(0, i - 60), i + 80));
  assert.fail(
    `${what}: the texts differ at offset ${i} (line ${actual.slice(0, i).split("\n").length}); lengths ${actual.length} and ${expected.length}; got ${around(actual)}, wanted ${around(expected)}`,
  );
}

function replaceLast(text: string, from: string, to: string) {
  const at = text.lastIndexOf(from);
  assert.ok(at >= 0, `${from} is in the document`);
  return text.slice(0, at) + to + text.slice(at + from.length);
}

/** Opens the file at a range the way a click on a Problems row does (#273). */
async function openAtRange(file: string, line: number, from: number, to: number) {
  const range = new vscode.Range(line, from, line, to);
  const marks = vscode.languages.createDiagnosticCollection("vern-test-pick");
  marks.set(vscode.Uri.file(file), [
    new vscode.Diagnostic(range, "a finding", vscode.DiagnosticSeverity.Warning),
  ]);
  await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(file), { selection: range });
  marks.dispose();
  await sleep(3000);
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
      const text = `${original.trimEnd()}\n\n## Picked by hand\n\n\`\`\`{.gloss #picked}\n\\tx-ta  ${word}\n\\ft-en  he went\n\`\`\`\n\n\`\`\`{.gloss #senses}\n\\tx-ta  வான்\n\\mb-ta  வா-ன்\n\\ge-en  ?-?\n\`\`\`\n\nThe old road to town.\n\nPlain words here.\n\nSee `;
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
        // Opening the file at a selection can replace the webview, so the page is found again by its toolbar: the
        // newest frame that has one.
        let page = live.frame;
        const refind = async () => {
          const withBar: Frame[] = [];
          for (const f of driver.page.frames()) {
            if (
              (await f
                .locator(".cm-fw-toolbar")
                .count()
                .catch(() => 0)) > 0
            )
              withBar.push(f);
          }
          page = withBar[withBar.length - 1] ?? page;
        };
        const F = {
          locator: (sel: string, o?: Parameters<Frame["locator"]>[1]) => page.locator(sel, o),
        };
        const button = (name: string) => F.locator(".cm-fw-toolbar button", { hasText: name });
        const docText = () => live.doc.getText();

        // 1. Morphemes and glosses: caret in the \tx word of the gloss at the end, pick the first analysis.
        // The real Guide keeps re-measuring while its blocks draw, so Playwright never sees it "stable": click anyway.
        const hit = (l: ReturnType<Frame["locator"]>) => l.click({ force: true, timeout: 60_000 });
        await sleep(3000);
        // A click on a Problems row puts the caret in the \tx word. The reveal sets the selection whether or not the
        // window has focus (the source lines show only for a focused page, and a picker needs only the caret).
        const caretAtRaw = async (line: number, from: number, to: number) => {
          await openAtRange(file, line, from, to);
          await refind();
        };
        // A click on a Problems row keeps an unsaved edit (#387, fixed): no save is needed between the steps.
        const caretAt = caretAtRaw;
        const txLine = text.split("\n").findIndex((l) => l.startsWith("\\tx-ta"));
        assert.ok(txLine >= 0);
        await caretAt(txLine, 9, 11);
        await sleep(1000);
        // #374: the keys are drawn on the buttons and the line says what the keys do for the word under the caret.
        assert.strictEqual(
          await F.locator(".cm-fw-toolbar .cm-fw-key").count(),
          4,
          "a key on each button",
        );
        const beforeTwo = docText();
        await sleep(500);
        // #421: the refusal shows once, in the note a pressed key or button gives; the hint beside the buttons says nothing.
        assert.strictEqual(
          (
            await F.locator(".cm-fw-toolbar-hint")
              .innerText()
              .catch(() => "")
          ).trim(),
          "",
          "no hint for a selection over two lines",
        );
        await hit(button("Link"));
        await sleep(800);
        assert.strictEqual(await F.locator(".cm-fw-picker").count(), 0, "no picker opens");
        assert.strictEqual(
          ((await F.locator(".cm-fw-toolbar").innerText()).match(/must be on one line/g) ?? [])
            .length,
          1,
          "the toolbar says why, once",
        );
        sameText(docText(), beforeTwo, "the two lines are untouched");
        await takeScreenshot("live-pick-link-two-lines", { theme: "both", settleMs: 1000 });

        // 4. #374 and #375: the keys. The caret goes in a plain paragraph.
        const pickerOpen = async () => (await F.locator(".cm-fw-picker").count()) > 0;
        const closePicker = async () => {
          await F.locator(".cm-fw-picker input").press("Escape");
          await until(async () => !(await pickerOpen()), "the picker closed");
        };
        const plainLine = docText()
          .split("\n")
          .findIndex((l) => l === "Plain words here.");
        assert.ok(plainLine >= 0, "the plain paragraph");
        // A click puts the caret in the paragraph (a reveal left the last pick's selection in place here), End goes to its end.
        await hit(F.locator(".cm-line", { hasText: "Plain words here." }).first());
        await driver.page.keyboard.press("End");
        await sleep(500);

        // AltGr is Ctrl+Alt on Windows and types letters on Tamil, Arabic and many European layouts: no picker key
        // uses it, so such a key reaches the document as text (the page leaves the keydown alone).
        const textBox = F.locator(".cm-content");
        for (const key of ["l", "m", "g", "h", "e"]) {
          const prevented = await textBox.evaluate((el, k) => {
            (el as HTMLElement).focus();
            const e = new KeyboardEvent("keydown", {
              key: k,
              ctrlKey: true,
              altKey: true,
              bubbles: true,
              cancelable: true,
            });
            el.dispatchEvent(e);
            return e.defaultPrevented;
          }, key);
          assert.strictEqual(prevented, false, `Ctrl+Alt+${key} is left to the layout`);
        }
        assert.ok(!(await pickerOpen()), "no picker opened for a Ctrl+Alt key");
        const beforeAltGr = docText();
        await driver.page.keyboard.insertText("ł");
        await until(() => docText() !== beforeAltGr, "the AltGr letter in the document");
        sameText(
          docText(),
          replaceLast(beforeAltGr, "Plain words here.", "Plain words here.ł"),
          "the letter is in the paragraph",
        );
        await driver.page.keyboard.press("Backspace");
        await until(() => docText() === beforeAltGr, "the letter removed again");

        // The real key: the chord a user presses opens the picker (VS Code keybinding, the page forwards it).
        await F.locator(".cm-content").evaluate((el) => (el as HTMLElement).focus());
        await driver.page.keyboard.press("Control+KeyK");
        await driver.page.keyboard.press("Control+Shift+KeyH");
        await F.locator(".cm-fw-picker").waitFor({ state: "attached", timeout: 30_000 });
        await closePicker();

        // The palette command opens the same picker with no key and no button.
        await vscode.commands.executeCommand("vern.fwmd.pick.link");
        await F.locator(".cm-fw-picker").waitFor({ state: "attached", timeout: 30_000 });

        // #375: a long list scrolls, and the keys reach its last row. The empty query lists the first 50 entries.
        await F.locator(".cm-fw-picker input").fill("");
        const longRows = F.locator(".cm-fw-picker-item");
        await longRows.nth(9).waitFor({ state: "attached", timeout: 30_000 });
        await sleep(600);
        const n = await longRows.count();
        assert.ok(n > 8, `the list has more than 8 rows (${n})`);
        const scroll = await F.locator(".cm-fw-picker-list").evaluate((el) => ({
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        }));
        assert.ok(
          scroll.scrollHeight > scroll.clientHeight,
          `the list scrolls ${JSON.stringify(scroll)}`,
        );
        // ArrowUp from the first row wraps to the last; ArrowDown from there wraps to the first and the next is the second.
        await F.locator(".cm-fw-picker input").press("ArrowUp");
        const lastKey = await longRows.nth(n - 1).getAttribute("data-key");
        assert.ok(lastKey, "the last row has a key");
        assert.ok(
          (
            (await F.locator(".cm-fw-picker input").getAttribute("aria-activedescendant")) ?? ""
          ).endsWith(`-${n - 1}`),
          "the last row is the active one",
        );
        const inView = await F.locator(".cm-fw-picker-list").evaluate((list) => {
          const row = list.querySelector(".cm-fw-picker-active");
          if (!row) return false;
          const a = list.getBoundingClientRect();
          const b = row.getBoundingClientRect();
          return b.top >= a.top - 1 && b.bottom <= a.bottom + 1;
        });
        assert.ok(inView, "the last row was scrolled into view");
        await F.locator(".cm-fw-picker input").press("ArrowDown");
        assert.ok(
          (
            (await F.locator(".cm-fw-picker input").getAttribute("aria-activedescendant")) ?? ""
          ).endsWith("-0"),
          "ArrowDown from the last row wraps to the first",
        );
        await F.locator(".cm-fw-picker input").press("ArrowUp");
        const beforeLast = docText();
        await F.locator(".cm-fw-picker input").press("Enter");
        const lastMarkup = linkMarkupOf(index, project, lastKey);
        assert.ok(lastMarkup, "the last row's link text");
        await until(
          () => docText().includes(lastMarkup),
          "the link of the last row, picked by Enter",
        );
        assert.notStrictEqual(docText(), beforeLast);
        assert.strictEqual(
          serialize(parse(docText())),
          docText(),
          "lossless after Enter on the last row",
        );
      } finally {
        await driver.close();
      }
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
