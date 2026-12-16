// #319: the live editor draws resolved writing systems (the standard's own font and direction rules, with and without
// front matter), its tree reads gloss tiers and div languages, and the standard's `check()` reaches Problems and the page.
import * as assert from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { REPORTED_BY_VERN } from "../../src/features/fwmd-standard-findings.ts";
import { takeScreenshot } from "./screenshot.ts";
import { openLive, WebviewDriver } from "./webview-driver.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 20_000) {
  const deadline = Date.now() + ms;
  while (!(await cond()) && Date.now() < deadline) await sleep(50);
  assert.ok(await cond(), `timed out waiting for ${what}`);
}

const STANDARD = "markdown-it-fwmd";
const found = (uri: vscode.Uri, code: string) =>
  vscode.languages.getDiagnostics(uri).filter((d) => d.source === STANDARD && d.code === code);

// Public text only: Tamil `தமிழ்` (Tamil), Arabic `كتاب` (book). `ta` is not declared in front matter except for its keyboard,
// so its font comes from the standard's script defaults; `ar` is not declared at all.
const GUIDE = [
  "---",
  "fwmd: 1",
  'vernacular: "ta"',
  'analysis: "en"',
  "writing-systems:",
  "  ta:",
  '    keyboard: "tamil99"',
  "---",
  "",
  "## GDR-1 Words in three scripts",
  "",
  "The verb [தமிழ்]{.v} is Tamil, [كتاب]{lang=ar} is Arabic, and see [the entry](/lexicon/palit){guid=not-a-guid}.",
  "",
  "::: {lang=ar dir=rtl}",
  "هذه فقرة كاملة بالعربية، تكتب من اليمين الى اليسار.",
  ":::",
  "",
  "```{.gloss #ex-ta}",
  "\\tx-ta  தமிழ் பேசு",
  "\\mb-ta  தமிழ் பேசு",
  "\\ge-en  Tamil speak",
  "\\ft-en  'speak Tamil'",
  "```",
  "",
].join("\n");

suite("live Guide editor: writing systems and the standard's checks (#319)", () => {
  let api: VernApi;
  let driver: WebviewDriver;

  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    api = await ext.activate();
    driver = await WebviewDriver.connect();
  });
  suiteTeardown(async () => {
    await driver.close();
  });
  teardown(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("Tamil and Arabic get the standard's font and direction; check() adds what vern does not report", async function () {
    this.timeout(120_000);
    const file = join(mkdtempSync(join(tmpdir(), "vern-fwmd-ws-")), "ws.fw.md");
    writeFileSync(file, GUIDE);
    const uri = vscode.Uri.file(file);
    const live = await openLive(driver, uri);

    // Fonts and direction, from the standard's resolver: no font is written for ta or ar in the file.
    const looks = await live.frame.evaluate(() => {
      const css = (el: Element | null) =>
        el
          ? {
              font: getComputedStyle(el).fontFamily,
              lang: el.getAttribute("lang"),
              dir: el.getAttribute("dir"),
            }
          : undefined;
      const spans = [...document.querySelectorAll(".cm-fw-span")];
      return {
        tamil: css(spans.find((s) => s.getAttribute("lang") === "ta") ?? null),
        arabic: css(spans.find((s) => s.getAttribute("lang") === "ar") ?? null),
        divLine: css(document.querySelector('.cm-line[lang="ar"][dir="rtl"]')),
      };
    });
    assert.ok(looks.tamil?.font.includes("Noto Serif Tamil"), JSON.stringify(looks.tamil));
    assert.strictEqual(looks.tamil?.dir, "ltr");
    assert.ok(looks.arabic?.font.includes("Scheherazade New"), JSON.stringify(looks.arabic));
    assert.strictEqual(looks.arabic?.dir, "rtl");
    assert.ok(looks.divLine?.font.includes("Scheherazade New"), JSON.stringify(looks.divLine));

    // The standard's check(): the bad keyboard and the bad guid, which vern has no check for, and nothing vern reports.
    await until(
      () =>
        found(uri, "fwmd.ws.bad-keyboard").length === 1 &&
        found(uri, "fwmd.link.bad-guid").length === 1,
      "the standard's findings in Problems",
    );
    const mine = vscode.languages.getDiagnostics(uri).filter((d) => d.source === STANDARD);
    for (const d of mine) assert.ok(!REPORTED_BY_VERN.has(String(d.code)), `duplicate ${d.code}`);
    const all = vscode.languages.getDiagnostics(uri);
    const keys = all.map((d) => `${String(d.code)}@${d.range.start.line}`);
    assert.strictEqual(new Set(keys).size, keys.length, `a finding twice: ${keys}`);
    // fwmd.ws.undeclared (ar) is vern's own finding, shown once.
    assert.ok(all.some((d) => d.code === "fwmd.ws.undeclared" && d.source !== STANDARD));
    const guid = found(uri, "fwmd.link.bad-guid")[0];
    assert.strictEqual(guid?.range.start.line, 11);
    assert.strictEqual(guid?.severity, vscode.DiagnosticSeverity.Error);
    // The page squiggles the bad guid in the same pass.
    // (attached, not visible: the `{guid=...}` markup is hidden until the caret is on its line.)
    await live.frame.waitForSelector(".cm-lintRange-error", { state: "attached", timeout: 20_000 });

    // The caret on the gloss shows its source with each tier's text in the tier's language and font.
    await live.frame.locator(".cm-fw-block-gloss").first().click();
    const tier = live.frame.locator('.cm-line .cm-fw-span[lang="ta"]').last();
    await tier.waitFor({ timeout: 10_000 });
    assert.ok(
      (await tier.evaluate((e) => getComputedStyle(e).fontFamily)).includes("Noto Serif Tamil"),
    );
    await takeScreenshot("live-writing-systems", { theme: "both", settleMs: 800 });

    // With the caret on the paragraph the markup shows, and the squiggle is under the bad guid.
    await live.frame.locator(".cm-line", { hasText: "is Arabic" }).first().click();
    await live.frame
      .locator(".cm-lintRange-error")
      .first()
      .waitFor({ state: "visible", timeout: 10_000 });
    await takeScreenshot("live-writing-systems-check", { theme: "both", settleMs: 800 });

    // Fixing the keyboard in the file clears that finding; the guid stays.
    const edit = new vscode.WorkspaceEdit();
    const doc = live.doc;
    const at = doc.positionAt(doc.getText().indexOf("tamil99"));
    edit.insert(uri, at, "keyman:");
    await vscode.workspace.applyEdit(edit);
    await until(
      () => found(uri, "fwmd.ws.bad-keyboard").length === 0,
      "the keyboard finding to clear",
    );
    assert.strictEqual(found(uri, "fwmd.link.bad-guid").length, 1);
    assert.deepStrictEqual(api.fwmdEditor.pageErrors(), []);

    // Closing the editor takes the findings out of Problems.
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await until(() => found(uri, "fwmd.link.bad-guid").length === 0, "findings to clear on close");
  });
});
