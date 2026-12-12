import * as assert from "node:assert";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { type OpenLive, openLive, WebviewDriver } from "./webview-driver.ts";

// dist/test/fwmd-editor.test.cjs -> repo root
const root = resolve(__dirname, "../../../..");
const guides = join(root, "packages/fwmd/test/guides");
const read = (name: string) => readFileSync(join(guides, name), "utf8");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 15_000) {
  const deadline = Date.now() + ms;
  while (!(await cond()) && Date.now() < deadline) await sleep(40);
  assert.ok(await cond(), `timed out waiting for ${what}`);
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * 0.95)] ?? 0;

/** A real-sized Guide from public text: the three public guides repeated until it has the tam Guide's 1,650 lines. */
function bigGuide(): string {
  const parts = ["phonology.fw.md", "mixed-scripts.fw.md", "frame.fw.md"].map(read);
  const out: string[] = [];
  let lines = 0;
  for (let i = 0; lines < 1650; i++) {
    const part = parts[i % parts.length] ?? "";
    out.push(part);
    lines += part.split("\n").length;
  }
  return out.join("\n");
}

function scratch(name: string, text: string): vscode.Uri {
  const file = join(mkdtempSync(join(tmpdir(), "vern-fwmd-live-")), name);
  writeFileSync(file, text);
  return vscode.Uri.file(file);
}

/** Numbers for the PR report: appended as JSON lines when VERN_FWMD_METRICS names a file. */
function metric(label: string, values: Record<string, number | string>): void {
  console.log(`METRIC ${label} ${JSON.stringify(values)}`);
  const out = process.env.VERN_FWMD_METRICS;
  if (out) appendFileSync(out, `${JSON.stringify({ label, ...values })}\n`);
}

/** Times keystrokes inside the page: keydown to the DOM having changed, per key. */
async function installLatencyProbe(live: OpenLive): Promise<void> {
  await live.frame.evaluate(() => {
    const w = window as unknown as { __lat: number[] };
    w.__lat = [];
    let t0: number | undefined;
    addEventListener(
      "keydown",
      () => {
        t0 = performance.now();
      },
      true,
    );
    const target = document.querySelector(".cm-content");
    if (!target) return;
    new MutationObserver(() => {
      if (t0 !== undefined) {
        w.__lat.push(performance.now() - t0);
        t0 = undefined;
      }
    }).observe(target, { childList: true, subtree: true, characterData: true });
  });
}

suite("vern live Guide editor, in real VS Code (#237)", () => {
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

  test("typing reaches the document, Ctrl+S saves it, undo and redo are VS Code's, and an outside edit shows in the page", async function () {
    this.timeout(90_000);
    const original = read("phonology.fw.md");
    const uri = scratch("phonology.fw.md", original);
    const live = await openLive(driver, uri);
    const doc = live.doc;

    await live.focusEditor();
    await driver.page.keyboard.press("Control+Home");
    await driver.page.keyboard.type("ZQ");
    await until(() => doc.getText().startsWith("ZQ---"), "the typing to reach the document");
    assert.ok(doc.isDirty, "typing makes the document dirty");

    await driver.page.keyboard.press("Control+S");
    await until(() => !doc.isDirty, "Ctrl+S to save");
    assert.ok(
      readFileSync(uri.fsPath, "utf8").startsWith("ZQ---"),
      "the file on disk has the typing",
    );

    // Undo belongs to the workbench: the page keeps no history of its own, so one stack serves Edit > Undo, the
    // keyboard and the text editor beside it.
    await driver.page.keyboard.press("Control+Z");
    await until(() => !doc.getText().startsWith("ZQ"), "Ctrl+Z to reach the document");
    await until(
      () => live.contentText().then((t) => !t.includes("ZQ")),
      "the page to follow the undo",
    );
    await driver.page.keyboard.press("Control+Shift+Z");
    await until(() => doc.getText().startsWith("Z"), "Ctrl+Shift+Z to redo");

    // Let the page and the host agree on the redo before the next edit: two edits in one breath are the sync's
    // known race (a line moved under an edit in flight), which a person cannot cause.
    await until(
      () => api.fwmdEditor.authorityText(uri) === doc.getText().replace(/\r\n/g, "\n"),
      "the host to have caught up",
    );
    // An edit made elsewhere (here: through the API, as a text editor or a formatter would) appears in the page.
    const edit = new vscode.WorkspaceEdit();
    edit.insert(uri, doc.positionAt(doc.getText().indexOf("The prefix")), "SAVED-ELSEWHERE ");
    await vscode.workspace.applyEdit(edit);
    await until(
      async () => (await live.contentText()).includes("SAVED-ELSEWHERE"),
      "the outside edit in the page",
    );

    // Ctrl+F is the page's own find, not the workbench's.
    await driver.page.keyboard.press("Control+F");
    await until(async () => (await live.frame.locator(".cm-search").count()) > 0, "the find panel");

    assert.deepStrictEqual(
      api.fwmdEditor.pageErrors(),
      [],
      "the page reported no error or CSP block",
    );
    assert.strictEqual(api.fwmdEditor.resyncs(), 0, "the two sides never had to be reset");
  });

  test("a click puts the caret on the line clicked, and that line shows its markup", async function () {
    this.timeout(60_000);
    const live = await openLive(driver, scratch("mixed.fw.md", read("mixed-scripts.fw.md")));
    await sleep(600);
    // Cards and widgets above the paragraph used to be measured without their margins, so a click landed one line low.
    for (const [clicked, marked] of [
      ["borrowed", "{.v}"],
      ["numbers 1234", "{ws=ar}"],
    ] as const) {
      await live.frame.locator(".cm-line", { hasText: clicked }).first().click();
      await driver.page.keyboard.type("Q");
      await until(() => live.doc.getText().includes("Q"), "the typed letter in the document");
      const line =
        live.doc
          .getText()
          .split("\n")
          .find((l) => l.includes("Q")) ?? "";
      assert.ok(
        line.includes(marked) || line.includes(clicked.split(" ")[0] ?? ""),
        `typed into ${JSON.stringify(line.slice(0, 50))}, not the line clicked (${clicked})`,
      );
      assert.ok(line.length > 20, "not a blank line");
      await until(
        async () => (await live.contentText()).includes(marked),
        `the markup ${marked} shown on the caret's line`,
      );
      await driver.page.keyboard.press("Backspace");
      await until(() => !live.doc.getText().includes("Q"), "the letter to go again");
    }
  });

  test("an unsaved edit in the text editor and the live editor stay one document", async function () {
    this.timeout(60_000);
    const uri = scratch("frame.fw.md", read("frame.fw.md"));
    const live = await openLive(driver, uri);
    await live.focusEditor();
    await driver.page.keyboard.press("Control+End");
    await driver.page.keyboard.type("LIVE");
    await until(() => live.doc.getText().endsWith("LIVE"), "typing in the page");
    const text = await vscode.workspace.openTextDocument(uri);
    assert.strictEqual(text, live.doc, "VS Code holds one TextDocument for both editors");
    await vscode.commands.executeCommand("vern.fwmd.openText", uri);
    await until(
      () => vscode.window.activeTextEditor?.document.uri.toString() === uri.toString(),
      "the text editor to open",
    );
    assert.ok(vscode.window.activeTextEditor?.document.getText().endsWith("LIVE"));
  });

  test("the writing systems named in the file's front matter set the fonts, and a file that names none still draws", async function () {
    this.timeout(60_000);
    const live = await openLive(driver, scratch("mixed.fw.md", read("mixed-scripts.fw.md")));
    const fonts = await live.frame.evaluate(() => {
      const family = (el: Element | null) => (el ? getComputedStyle(el).fontFamily : "");
      const spans = [...document.querySelectorAll(".cm-fw-span")];
      return {
        vernacular: family(document.querySelector(".cm-fw-v")),
        rtl: spans
          .filter((s) => s.getAttribute("dir") === "rtl")
          .map((s) => family(s))
          .at(0),
      };
    });
    assert.ok(fonts.vernacular.includes("Doulos SIL"), `vernacular font was ${fonts.vernacular}`);
    assert.ok(fonts.vernacular.endsWith("monospace"), "the stack falls back to the editor font");
    assert.ok(fonts.rtl?.includes("Scheherazade New"), `Arabic font was ${fonts.rtl}`);

    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const bare = await openLive(driver, scratch("bare.fw.md", "A word [kitabu]{.v} and more.\n"));
    const shown = await bare.frame.locator(".cm-fw-v").first().innerText();
    assert.strictEqual(shown, "kitabu");
    assert.deepStrictEqual(api.fwmdEditor.pageErrors(), []);
  });

  test("the query card shows the Guide's live result for its block", async function () {
    this.timeout(60_000);
    const live = await openLive(driver, scratch("phonology.fw.md", read("phonology.fw.md")));
    await until(
      async () => (await live.frame.locator(".vern-guide-query").count()) > 0,
      "the live result inside the query card",
    );
    const state = await live.frame.locator(".vern-guide-query").first().getAttribute("data-state");
    assert.ok(state, "the result says what state it is in");
    assert.match(await live.frame.locator(".vern-guide-query").first().innerText(), /Live result/);
  });

  test("on a real-sized Guide it opens quickly, types without lag, and hovering while scrolling throws nothing", async function () {
    this.timeout(180_000);
    const text = bigGuide();
    const tam = process.env.VERN_FWMD_TAM;
    const sizes: [string, string][] = [["generated-1650", text]];
    if (tam) sizes.push(["tam-guide", readFileSync(tam, "utf8")]);
    for (const [label, body] of sizes) {
      const lines = body.split("\n").length;
      const live = await openLive(driver, scratch("big.fw.md", body));
      await installLatencyProbe(live);
      await live.focusEditor();
      await driver.page.keyboard.press("Control+Home");
      await driver.page.keyboard.press("PageDown");
      const hostMs: number[] = [];
      for (const ch of "the quick brown fox jumps over a lazy dog") {
        const before = live.doc.version;
        const t0 = performance.now();
        await driver.page.keyboard.type(ch);
        await until(() => live.doc.version > before, "the key to reach the document", 5_000);
        hostMs.push(performance.now() - t0);
        await sleep(25);
      }
      const pageMs = await live.frame.evaluate(
        () => (window as unknown as { __lat: number[] }).__lat,
      );
      metric(label, {
        lines,
        openMs: Math.round(live.openMs),
        pageKeyMedianMs: Math.round(median(pageMs) * 10) / 10,
        pageKeyP95Ms: Math.round(p95(pageMs) * 10) / 10,
        pageKeys: pageMs.length,
        keyToDocumentMedianMs: Math.round(median(hostMs)),
        keyToDocumentP95Ms: Math.round(p95(hostMs)),
      });
      assert.ok(live.openMs < 10_000, `opened in ${live.openMs} ms`);
      assert.ok(median(pageMs) < 150, `median keystroke ${median(pageMs)} ms in the page`);

      // Rest the pointer, scroll elsewhere, let the hover timer fire: CodeMirror used to throw from posAtCoords.
      for (let i = 0; i < 14; i++) {
        await driver.page.mouse.move(520, 300);
        await driver.page.mouse.move(540, 320);
        await live.frame.evaluate((n) => {
          const s = document.querySelector(".cm-scroller");
          if (s) s.scrollTop = n * 1500;
        }, i);
        await sleep(420);
      }
      assert.deepStrictEqual(api.fwmdEditor.pageErrors(), [], `${label}: page errors`);
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });

  // Pictures: only when VERN_FWMD_SHOTS names a folder (a local run under xv.sh, never on a developer's display).
  test("pictures of the live editor", async function () {
    const dir = process.env.VERN_FWMD_SHOTS;
    if (!dir) return this.skip();
    this.timeout(240_000);
    mkdirSync(dir, { recursive: true });
    const config = vscode.workspace.getConfiguration();
    for (const [theme, name] of [
      ["Default Light Modern", "light"],
      ["Default Dark Modern", "dark"],
    ] as const) {
      await config.update("workbench.colorTheme", theme, vscode.ConfigurationTarget.Global);
      await sleep(1500);
      await vscode.commands.executeCommand("notifications.clearAll");
      const mixed = await openLive(driver, scratch("mixed.fw.md", read("mixed-scripts.fw.md")));
      await sleep(800);
      await mixed.shot(join(dir, `mixed-scripts-${name}.png`));
      // The caret on a line shows that line's markup, dimmed; the rest stays rendered.
      await mixed.frame.locator(".cm-line", { hasText: "borrowed" }).first().click();
      await sleep(500);
      await mixed.shot(join(dir, `caret-on-line-${name}.png`));
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");

      const phon = await openLive(driver, scratch("phonology.fw.md", read("phonology.fw.md")));
      await sleep(1200);
      await phon.frame.locator(".cm-fw-block-interlinear").first().scrollIntoViewIfNeeded();
      await sleep(500);
      await phon.shot(join(dir, `interlinear-${name}.png`));
      await phon.frame.locator(".cm-fw-block-fence").first().scrollIntoViewIfNeeded();
      await sleep(600);
      await phon.shot(join(dir, `query-card-${name}.png`));
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
    const tam = process.env.VERN_FWMD_TAM;
    if (tam) {
      const big = await openLive(driver, scratch("tam.fw.md", readFileSync(tam, "utf8")));
      await sleep(1500);
      await big.shot(join(dir, "tam-top.png"));
      await big.frame.evaluate(() => {
        const scroller = document.querySelector(".cm-scroller");
        if (scroller) scroller.scrollTop = 40_000;
      });
      await sleep(900);
      await big.shot(join(dir, "tam-vernacular.png"));
    }
    await config.update("workbench.colorTheme", undefined, vscode.ConfigurationTarget.Global);
  });
});
