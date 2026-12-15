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
        await until(
          async () =>
            (
              await F.locator(".cm-fw-toolbar-hint")
                .innerText()
                .catch(() => "")
            ).includes("+M to pick the morphemes of"),
          "the hint for a word of a gloss that has only \\tx",
        );
        await takeScreenshot("live-pick-hint", { theme: "both", settleMs: 800 });
        await hit(button("Morphemes"));
        await F.locator(".cm-fw-picker-item")
          .first()
          .waitFor({ state: "attached", timeout: 30_000 })
          .catch(async (e) => {
            await takeScreenshot("live-pick-debug", { theme: "light", settleMs: 500 });
            const note = await F.locator(".cm-fw-toolbar").innerText();
            const frames = driver.page.frames().length;
            const n = await F.locator(".cm-fw-picker-item").count();
            const box = await F.locator(".cm-fw-picker")
              .boundingBox()
              .catch(() => null);
            throw new Error(
              `no picker rows; the toolbar says "${note}"; ${n} rows in ${frames} frames, picker at ${JSON.stringify(box)}: ${e}`,
            );
          });
        // #375: every analysis is listed, and the count is said.
        await sleep(600);
        const all = wireAnalyses(last, index.ws(), index);
        assert.strictEqual(
          await F.locator(".cm-fw-picker-item").count(),
          all.length,
          "every analysis is a row",
        );
        assert.ok(
          (await F.locator(".cm-fw-picker-note").innerText()).startsWith(
            all.length === 1 ? "1 analysis" : `${all.length} analyses`,
          ),
          "the picker says how many analyses there are",
        );
        await takeScreenshot("live-pick-morphemes", { theme: "both", settleMs: 1200 });
        // A click, not Enter: the theme switch for the picture may have moved the focus out of the page.
        const beforeMorphemes = docText();
        await hit(F.locator(".cm-fw-picker-item").first());
        await until(
          () => docText().includes(expected.tiers.mb),
          "the picked \\mb word in the document",
        );
        const after = docText();
        // The whole document: only the \mb and \ge lines were added, under the \tx line (the writer pads a tier head to
        // 9 columns, so three spaces), and nothing else moved.
        sameText(
          after,
          replaceLast(
            beforeMorphemes,
            `\\tx-ta  ${word}`,
            `\\tx-ta  ${word}\n\\mb-ta   ${expected.tiers.mb}\n\\ge-en   ${expected.tiers.ge}`,
          ),
          "only the \\mb and \\ge lines were added",
        );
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

        // 1b. #372: one morpheme's gloss from the senses of the entries that have its form, in \mb and \ge of a
        // gloss written by hand (the engine is not asked): the caret in வா, then in ன்.
        const rows = F.locator(".cm-fw-picker-item");
        const glossPick = async (from: number, to: number, form: string, index_: number) => {
          // Put the caret on the morpheme; the page shows its hint ("... picks another gloss") once it is there. The
          // line is found again on each try, because the document may have moved under a reveal.
          let line = -1;
          const trace: string[] = [];
          for (let attempt = 0; attempt < 4; attempt++) {
            const all = docText().split("\n");
            line = all.findIndex((l) => l.startsWith("\\mb-ta  வா-ன்"));
            assert.ok(line >= 0, "the hand-made gloss is in the document");
            await caretAt(line, from, to);
            const hinted = await until(
              async () =>
                (
                  await F.locator(".cm-fw-toolbar-hint")
                    .innerText()
                    .catch(() => "")
                ).includes("+G picks another gloss"),
              "the gloss hint",
              8_000,
            ).then(
              () => true,
              () => false,
            );
            trace.push(`try ${attempt}: line ${line} of ${all.length}, hint ${hinted}`);
            snap(`after try ${attempt}`);
            if (hinted) break;
          }
          console.log(`[picker] ${trace.join("; ")}`);
          const senses = morphemeSenses(index, project, form);
          assert.ok(senses.length > index_, `${form} has ${senses.length} senses`);
          await hit(button("Gloss"));
          await rows
            .first()
            .waitFor({ state: "attached", timeout: 30_000 })
            .catch(async (e) => {
              const bar = await F.locator(".cm-fw-toolbar").innerText();
              const picker = await F.locator(".cm-fw-picker").count();
              const note = await F.locator(".cm-fw-picker-note").allInnerTexts();
              throw new Error(
                `no sense rows for ${form}; the toolbar says "${bar}"; ${picker} pickers, note ${JSON.stringify(note)}; line ${line} of ${docText().split("\n").length}, around it ${JSON.stringify(
                  docText()
                    .split("\n")
                    .slice(Math.max(0, line - 2), line + 3),
                )}, the caret was put at ${from}..${to}: ${e}`,
              );
            });
          await sleep(600);
          assert.strictEqual(await rows.count(), senses.length, "every sense is a row");
          assert.ok(
            (await F.locator(".cm-fw-picker-note").innerText()).includes(`${senses.length} sense`),
            "the picker says how many senses there are",
          );
          return senses;
        };
        // Where the document and the host's copy of the page's text stand (for the log when a pick goes missing).
        const snap = (label: string) =>
          console.log(
            `[picker] ${label}: ${docText().split("\n").length} lines, mb picked ${docText().includes(expected.tiers.mb)}, authority has it ${api.fwmdEditor.authorityText(vscode.Uri.file(file))?.includes(expected.tiers.mb)}, resyncs ${api.fwmdEditor.resyncs()}, retries ${api.fwmdEditor.retries()}, page errors ${api.fwmdEditor.pageErrors().length}`,
          );
        snap("before the gloss picks");
        const g0 = docText();
        const first0 = await glossPick(8, 9, "வா", 1);
        await takeScreenshot("live-pick-gloss", { theme: "both", settleMs: 1200 });
        await hit(rows.nth(1));
        const chosen0 = first0[1]?.gloss ?? "";
        await until(
          () => docText().includes(`\\ge-en  ${chosen0}-?`),
          "the first morpheme's gloss",
        );
        sameText(
          docText(),
          replaceLast(g0, "\\ge-en  ?-?", `\\ge-en  ${chosen0}-?`),
          "only the first morpheme's gloss changed",
        );
        const g1 = docText();
        const senses1 = await glossPick(11, 12, "ன்", 0);
        // #384: a gloss is one row per entry, with the parts of speech beside it.
        assert.strictEqual(
          new Set(senses1.map((x) => `${x.entry}|${x.gloss}`)).size,
          senses1.length,
          "no entry lists a gloss twice",
        );
        const manyPos = senses1.find((x) => (x.pos?.length ?? 0) > 1);
        assert.ok(manyPos, "a gloss of ன் has more than one part of speech in the sample");
        const rowTexts = await rows.allInnerTexts();
        assert.ok(
          rowTexts.some(
            (t) => t.includes(manyPos.gloss) && t.includes(manyPos.pos?.join(", ") ?? ""),
          ),
          `a row shows ${manyPos.gloss} with ${manyPos.pos?.join(", ")}: ${JSON.stringify(rowTexts)}`,
        );
        await takeScreenshot("live-pick-gloss-merged", { theme: "both", settleMs: 1000 });
        await hit(rows.first());
        const chosen1 = senses1[0]?.gloss ?? "";
        await until(
          () => docText().includes(`${chosen0}-${chosen1}`),
          "the second morpheme's gloss",
        );
        sameText(
          docText(),
          replaceLast(g1, `\\ge-en  ${chosen0}-?`, `\\ge-en  ${chosen0}-${chosen1}`),
          "only the second morpheme's gloss changed",
        );
        assert.strictEqual(
          serialize(parse(docText())),
          docText(),
          "lossless after the gloss picks",
        );
        const sg = glossBlocks(parse(docText())).find((g) => g.gloss.id === "senses")?.gloss;
        assert.ok(
          sg && analyseGloss(sg, { vernacular: "ta", analysis: "en" }).alignment,
          "aligned",
        );

        // The caret is still in the gloss tier, where a link cannot go: the button says so.
        assert.ok(await button("Link").isDisabled(), "Link is disabled inside a gloss tier");

        // 2. Link: caret at the end of the last paragraph, pick a lexicon entry, then change it to another one.
        const lastLine = docText().split("\n").length - 1;
        await caretAt(lastLine, 0, 4);
        await hit(button("Link"));
        const input = F.locator(".cm-fw-picker input");
        await input.fill("செல்");
        const items = F.locator(".cm-fw-picker-item");
        await items.first().waitFor({ state: "attached", timeout: 30_000 });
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
        const linkLine = docText().split("\n").length - 1;
        await caretAt(linkLine, 6, 8);
        await hit(button("Link"));
        await F.locator(".cm-fw-picker input").fill("");
        await items.nth(1).waitFor({ state: "attached", timeout: 30_000 });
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

        // 3. #373: the selected words stay as the link's text.
        const roadLine = docText()
          .split("\n")
          .findIndex((l) => l.startsWith("The old road"));
        assert.ok(roadLine >= 0);
        await caretAt(roadLine, 3, 4);
        for (let i = 0; i < "old road".length; i++)
          await driver.page.keyboard.press("Shift+ArrowRight");
        await until(
          async () =>
            (
              await F.locator(".cm-fw-toolbar-hint")
                .innerText()
                .catch(() => "")
            ).includes("link the selected words"),
          "the hint for selected words",
        );
        const beforeWords = docText();
        await hit(button("Link"));
        await F.locator(".cm-fw-picker input").fill("செல்");
        await items.first().waitFor({ state: "attached", timeout: 30_000 });
        await sleep(600);
        const third = await items.first().getAttribute("data-key");
        assert.ok(third, "the picker lists an item for the selected words");
        await hit(items.first());
        const withWords = linkMarkupOf(index, project, third, "old road");
        assert.ok(withWords);
        await until(() => docText().includes(withWords), "the link with the selected words").catch(
          async (e) => {
            const bar = await F.locator(".cm-fw-toolbar").innerText();
            const road = docText()
              .split("\n")
              .filter((l) => l.length < 400 && /road|town/.test(l));
            const open = await F.locator(".cm-fw-picker").count();
            throw new Error(
              `${e.message}; the toolbar says ${JSON.stringify(bar)}; pickers open ${open}; lines with road: ${JSON.stringify(road)}; wanted ${withWords}`,
            );
          },
        );
        sameText(
          docText(),
          replaceLast(beforeWords, "The old road to town.", `The ${withWords} to town.`),
          "only the selected words became the link",
        );
        assert.strictEqual(
          serialize(parse(docText())),
          docText(),
          "lossless after the selected-words link",
        );

        // 3b. #385: the caret in a link the Writer gave her own words, and another target picked: her words stay.
        const ownLine = docText()
          .split("\n")
          .findIndex((l) => l.includes(withWords));
        assert.ok(ownLine >= 0, "the link with her words is in the document");
        await caretAt(ownLine, 6, 7);
        const beforeChange = docText();
        await hit(button("Link"));
        await F.locator(".cm-fw-picker input").fill("");
        await items.nth(2).waitFor({ state: "attached", timeout: 30_000 });
        await sleep(600);
        const fourth = await items.nth(2).getAttribute("data-key");
        assert.ok(fourth && fourth !== third, "another target is listed");
        await hit(items.nth(2));
        const changedWords = linkMarkupOf(index, project, fourth, "old road");
        assert.ok(changedWords);
        await until(() => docText().includes(changedWords), "the link to the other target");
        sameText(
          docText(),
          replaceLast(beforeChange, withWords, changedWords),
          "only the link's target changed; her words stayed",
        );
        assert.strictEqual(serialize(parse(docText())), docText(), "lossless after the change");

        // 3c. #385: words over two lines have no one line to be a link's text: the picker says so and the text is untouched.
        await caretAt(ownLine, 0, 1);
        // To the end of the document: more than one line however the first one wraps.
        await driver.page.keyboard.press("Control+Shift+End");
        const beforeTwo = docText();
        // #421: the refusal shows once, in the note a pressed key or button gives; the hint beside the buttons says nothing.
        const hintNow = () =>
          F.locator(".cm-fw-toolbar-hint").evaluate((e) => (e.textContent ?? "").trim());
        await until(
          async () => (await hintNow().catch(() => "?")) === "",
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
