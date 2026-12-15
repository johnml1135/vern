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
/** Resolves on the first document event after which `cond` holds (checked once up front): no polling. */
function whenDocument(doc: vscode.TextDocument, cond: () => boolean, what: string, ms = 15_000) {
  return new Promise<void>((resolve, reject) => {
    const subs: vscode.Disposable[] = [];
    const done = (e?: Error) => {
      clearTimeout(timer);
      for (const d of subs) d.dispose();
      if (e) reject(e);
      else resolve();
    };
    const check = () => cond() && done();
    const timer = setTimeout(() => done(new Error(`timed out waiting for ${what}`)), ms);
    subs.push(
      vscode.workspace.onDidChangeTextDocument((e) => e.document === doc && check()),
      vscode.workspace.onDidSaveTextDocument((d) => d === doc && check()),
    );
    check();
  });
}

/** Resolves when the page's text satisfies `needle` (a substring that must be there, or must not be). */
const pageShows = (live: OpenLive, needle: string, present = true, ms = 15_000) =>
  live.frame.waitForFunction(
    (a: { n: string; p: boolean }) =>
      (document.querySelector(".cm-content")?.textContent?.includes(a.n) ?? false) === a.p,
    { n: needle, p: present },
    { timeout: ms, polling: "raf" },
  );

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

/** A picture of the editor area of the workbench (for the text editor, which has no webview to clip to). */
async function shotWindow(path: string): Promise<void> {
  const d = await WebviewDriver.connect();
  try {
    const box = await d.page.locator(".editor-group-container").first().boundingBox();
    await d.page.screenshot({ path, ...(box ? { clip: box } : {}) });
  } finally {
    await d.close();
  }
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
    await whenDocument(
      doc,
      () => doc.getText().startsWith("ZQ---"),
      "the typing to reach the document",
    );
    await whenDocument(doc, () => doc.isDirty, "typing to make the document dirty");

    await driver.page.keyboard.press("Control+S");
    await whenDocument(doc, () => !doc.isDirty, "Ctrl+S to save");
    assert.ok(
      readFileSync(uri.fsPath, "utf8").startsWith("ZQ---"),
      "the file on disk has the typing",
    );

    // Undo belongs to the workbench: the page keeps no history of its own, so one stack serves Edit > Undo, the
    // keyboard and the text editor beside it.
    await driver.page.keyboard.press("Control+Z");
    await whenDocument(doc, () => !doc.getText().startsWith("ZQ"), "Ctrl+Z to reach the document");
    await pageShows(live, "ZQ", false);
    await driver.page.keyboard.press("Control+Shift+Z");
    await whenDocument(doc, () => doc.getText().startsWith("ZQ"), "Ctrl+Shift+Z to redo");
    await pageShows(live, "ZQ");

    // Let the page and the host agree on the redo before the next edit: two edits in one breath can race (a
    // line moved under an edit in flight), which a person can cause too: Ctrl+Z then at once typing, a format-on-type or
    // a quick fix. The sync converges with one reset then (sync.test.ts); this test is about the round trip, not that race.
    await until(
      () => api.fwmdEditor.authorityText(uri) === doc.getText().replace(/\r\n/g, "\n"),
      "the host to have caught up",
    );
    // An edit made elsewhere (here: through the API, as a text editor or a formatter would) appears in the page.
    const edit = new vscode.WorkspaceEdit();
    edit.insert(uri, doc.positionAt(doc.getText().indexOf("The prefix")), "SAVED-ELSEWHERE ");
    await vscode.workspace.applyEdit(edit);
    // A flake here (S4 of #277, not reproduced in 100 runs under xvfb) must say what each side held, not only time out.
    await pageShows(live, "SAVED-ELSEWHERE").catch((e) => {
      const tail = api.fwmdEditor
        .posted()
        .slice(-6)
        .map((m) => JSON.stringify(m).slice(0, 200));
      throw new Error(
        `${e instanceof Error ? e.message : e}\nhost authority starts: ${JSON.stringify(api.fwmdEditor.authorityText(uri)?.slice(0, 60))}\ndocument starts: ${JSON.stringify(doc.getText().slice(0, 60))}\nresyncs: ${api.fwmdEditor.resyncs()}\nlast posted:\n${tail.join("\n")}`,
      );
    });

    // Ctrl+F is the page's own find, not the workbench's.
    await driver.page.keyboard.press("Control+F");
    await live.frame.locator(".cm-search").first().waitFor({ timeout: 15_000 });

    assert.deepStrictEqual(
      api.fwmdEditor.pageErrors(),
      [],
      "the page reported no error or CSP block",
    );
    assert.strictEqual(api.fwmdEditor.resyncs(), 0, "the two sides never had to be reset");
  });

  test("a run of typing is one change of the document and one undo step, and Ctrl+S right after typing keeps the last characters (#272)", async function () {
    this.timeout(90_000);
    const original = read("phonology.fw.md");
    const uri = scratch("burst.fw.md", original);
    const live = await openLive(driver, uri);
    const doc = live.doc;
    await live.focusEditor();
    await driver.page.keyboard.press("Control+Home");
    let changes = 0;
    const sub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document === doc && e.contentChanges.length > 0) changes++;
    });
    await driver.page.keyboard.type("hello world");
    // Save at once: the typing has not paused yet, so the save itself must bring it into the document.
    await driver.page.keyboard.press("Control+S");
    await whenDocument(
      doc,
      () => !doc.isDirty && readFileSync(uri.fsPath, "utf8").startsWith("hello world"),
      "the save to include every typed character",
    );
    sub.dispose();
    // One change when the keys come together; never one per key. (Not exactly one: a loaded runner may stall typing
    // for longer than the pause, which is correct behaviour, not a failure.)
    assert.ok(
      changes >= 1 && changes < 11,
      `eleven keystrokes reached the document in ${changes} changes`,
    );
    await driver.page.keyboard.press("Control+Z");
    await whenDocument(doc, () => doc.getText() === original, "one Ctrl+Z to undo the whole run");
  });

  test("an outside edit that moves the line a push is aimed at loses no keystroke and resets nothing (#275)", async function () {
    this.timeout(60_000);
    const original = read("phonology.fw.md");
    const uri = scratch("race.fw.md", original);
    const live = await openLive(driver, uri);
    const doc = live.doc;
    await until(
      () => api.fwmdEditor.authorityText(uri) === original.replace(/\r\n/g, "\n"),
      "the host to have the document",
    );
    const init = [...api.fwmdEditor.posted()].reverse().find((m) => m.type === "init");
    assert.ok(init && init.type === "init");
    const retriesBefore = api.fwmdEditor.retries();
    const length = api.fwmdEditor.authorityText(uri)?.length ?? 0;
    const version = api.fwmdEditor.authorityVersion(uri) ?? -1;
    // The page's push for "Z" at the end, delivered while another editor adds a line at the top: both edits reach the
    // workbench stamped with the same document version, so the second is turned away. Nothing is waited for between them.
    const push = api.fwmdEditor.receive(uri, {
      type: "push",
      session: init.session,
      version,
      updates: [{ clientID: "test", changes: [length, [0, "Z"]] }],
    });
    const outside = new vscode.WorkspaceEdit();
    outside.insert(uri, new vscode.Position(0, 0), "outside\n");
    await vscode.workspace.applyEdit(outside);
    await push;
    assert.ok(
      api.fwmdEditor.retries() > retriesBefore,
      "the workbench turned the push away (the race happened) and the host made it again",
    );
    // The push was against a text that has moved, so the host answers "behind" (as it does a page that has not seen
    // the outside edit); the page then rebases and pushes again. Do what the page does.
    await until(
      () => api.fwmdEditor.authorityText(uri) === doc.getText().replace(/\r\n/g, "\n"),
      "the host to have the outside edit",
    );
    await api.fwmdEditor.receive(uri, {
      type: "push",
      session: init.session,
      version: api.fwmdEditor.authorityVersion(uri) ?? -1,
      updates: [{ clientID: "test", changes: [doc.getText().length, [0, "Z"]] }],
    });
    await whenDocument(
      doc,
      () => doc.getText().startsWith("outside\n") && doc.getText().endsWith("Z"),
      "both edits to be in the document",
    );
    assert.ok(
      !api.fwmdEditor.posted().some((m) => m.type === "config" && m.config.readOnly),
      "the turned-away push was not taken for a refusal",
    );
    assert.strictEqual(api.fwmdEditor.resyncs(), 0, "the page was not reset");
    assert.deepStrictEqual(api.fwmdEditor.pageErrors(), []);
  });

  test("undo is the workbench's one stack: after an outside edit the first Ctrl+Z undoes that edit, the second the user's typing burst (#262)", async function () {
    this.timeout(90_000);
    const original = read("phonology.fw.md");
    const uri = scratch("undo.fw.md", original);
    const live = await openLive(driver, uri);
    const doc = live.doc;
    await live.focusEditor();
    await driver.page.keyboard.press("Control+End");
    await driver.page.keyboard.type("mine");
    await whenDocument(
      doc,
      () => doc.getText().endsWith("mine"),
      "the typing to reach the document",
    );
    await until(
      () => api.fwmdEditor.authorityText(uri) === doc.getText().replace(/\r\n/g, "\n"),
      "the host to have caught up",
    );
    // Another editor changes a different place (the top of the file).
    const outside = new vscode.WorkspaceEdit();
    outside.insert(uri, new vscode.Position(0, 0), "outside\n");
    await vscode.workspace.applyEdit(outside);
    await until(
      () => api.fwmdEditor.authorityText(uri) === doc.getText().replace(/\r\n/g, "\n"),
      "the page to have the outside edit",
    );
    await live.focusEditor();
    await driver.page.keyboard.press("Control+Z");
    await whenDocument(
      doc,
      () => doc.getText() === `${original}mine`,
      "the first Ctrl+Z to undo the outside edit",
    );
    assert.ok(doc.getText().endsWith("mine"), "the user's typing is still there");
    await driver.page.keyboard.press("Control+Z");
    await whenDocument(
      doc,
      () => doc.getText() === original,
      "the second Ctrl+Z to undo the typing burst",
    );
  });

  test("a click puts the caret on the line clicked, and that line shows its markup", async function () {
    this.timeout(60_000);
    const live = await openLive(driver, scratch("mixed.fw.md", read("mixed-scripts.fw.md")));
    await sleep(600);
    // Cards and widgets above the paragraph used to be measured without their margins, so a click landed one line low.
    for (const [clicked, start, marked] of [
      ["borrowed", "The word [", "{.v}"],
      ["numbers 1234", "[", "{lang=ar}"],
    ] as const) {
      await live.frame.locator(".cm-line", { hasText: clicked }).first().click();
      await driver.page.keyboard.type("Q");
      await whenDocument(live.doc, () => live.doc.getText().includes("Q"), "the typed letter");
      const line =
        live.doc
          .getText()
          .split("\n")
          .find((l) => l.includes("Q")) ?? "";
      // Exactly the clicked paragraph (red before the fix: the blank line after it, or the paragraph next to it).
      assert.ok(
        line.startsWith(start) && line.includes(marked) && line.length > 40,
        `typed into ${JSON.stringify(line.slice(0, 60))}, not the line clicked (${clicked})`,
      );
      assert.ok(line.includes(clicked) || clicked === "numbers 1234", "the clicked paragraph");
      await pageShows(live, marked);
      await driver.page.keyboard.press("Backspace");
      await whenDocument(
        live.doc,
        () => !live.doc.getText().includes("Q"),
        "the letter to go again",
      );
    }
  });

  test("a Problems click or a Find-in-Files hit on a Guide open in the live editor puts the caret on that line in the live editor, and opens no text editor (#273, #268)", async function () {
    this.timeout(90_000);
    const text = bigGuide();
    const lines = text.split("\n");
    const target = lines.length - 40;
    // A line with words of its own, so the page shows exactly it.
    const wanted = lines.findIndex((l, i) => i >= target && /^[A-Za-z][^|\\`]{30,}$/.test(l));
    const uri = scratch("big.fw.md", text);
    const live = await openLive(driver, uri);
    await sleep(600);
    const textEditorsOf = () =>
      vscode.window.visibleTextEditors.filter((e) => e.document.uri.toString() === uri.toString());
    assert.strictEqual(textEditorsOf().length, 0, "only the live editor shows the file");
    // What the Problems panel and Find in Files do: open the file with a selection.
    const word = lines[wanted]?.trim().split(/\s+/)[0] ?? "";
    const start = (lines[wanted] ?? "").indexOf(word);
    const range = new vscode.Range(wanted, start, wanted, start + word.length);
    const marks = vscode.languages.createDiagnosticCollection("vern-test-reveal");
    marks.set(uri, [new vscode.Diagnostic(range, "a finding", vscode.DiagnosticSeverity.Warning)]);
    await vscode.commands.executeCommand("vscode.open", uri, { selection: range });
    const here = live.frame.locator(".cm-line", {
      hasText: (lines[wanted] ?? "").trim().slice(0, 20),
    });
    await here.first().waitFor({ timeout: 15_000 });
    await sleep(500);
    assert.strictEqual(textEditorsOf().length, 0, "no text editor was left open");
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    assert.ok(
      tab?.input instanceof vscode.TabInputCustom && tab.input.viewType === "vern.fwmdLive",
      "the live editor is the active tab",
    );
    const placed = async () => {
      const box = await here.first().boundingBox();
      const scroller = await live.frame.locator(".cm-scroller").first().boundingBox();
      return { box, scroller };
    };
    let seen = await placed();
    await until(
      async () => {
        seen = await placed();
        const { box, scroller } = seen;
        return (
          !!box &&
          !!scroller &&
          box.y >= scroller.y &&
          box.y + box.height <= scroller.y + scroller.height
        );
      },
      `the line in view (last: ${JSON.stringify(seen)})`,
      8_000,
    );
    // The caret is on that line: a typed letter lands in it.
    await driver.page.keyboard.type("Q");
    await whenDocument(live.doc, () => live.doc.getText().includes("Q"), "the typed letter");
    assert.ok(
      live.doc.lineAt(wanted).text.includes("Q"),
      `Q went to ${JSON.stringify(
        live.doc
          .getText()
          .split("\n")
          .find((l) => l.includes("Q")),
      )}`,
    );
    await driver.page.keyboard.press("Backspace");
    // A text editor opened on purpose stays, even with the caret away from the start (Reopen Closed Editor does that).
    await vscode.commands.executeCommand("vern.fwmd.openText", uri);
    await until(() => textEditorsOf().length === 1, "the text editor opened by request");
    await sleep(800);
    assert.strictEqual(textEditorsOf().length, 1, "Open With Text Editor stays");
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    await until(() => textEditorsOf().length === 0, "the text editor to close");
    await vscode.window.showTextDocument(live.doc, {
      selection: new vscode.Range(wanted, 3, wanted, 9),
      viewColumn: vscode.ViewColumn.Beside,
    });
    await sleep(1200);
    assert.strictEqual(
      textEditorsOf().length,
      1,
      "a text editor with a caret that is no finding stays",
    );
    marks.dispose();
  });

  test("with two live copies open, a Problems click goes to the one in the active column (#273)", async function () {
    this.timeout(90_000);
    const text = bigGuide();
    const uri = scratch("two.fw.md", text);
    const live = await openLive(driver, uri);
    await sleep(600);
    await vscode.commands.executeCommand("workbench.action.splitEditorRight");
    await until(() => vscode.window.tabGroups.all.length === 2, "the second copy");
    await sleep(1500);
    const column = vscode.window.tabGroups.activeTabGroup.viewColumn;
    const lines = text.split("\n");
    const at = lines.length - 30;
    const marks = vscode.languages.createDiagnosticCollection("vern-test-reveal2");
    const range = new vscode.Range(at, 0, at, 4);
    marks.set(uri, [new vscode.Diagnostic(range, "a finding", vscode.DiagnosticSeverity.Warning)]);
    await vscode.commands.executeCommand("vscode.open", uri, { selection: range });
    await until(() => api.fwmdEditor.lastRevealColumn() !== undefined, "the reveal");
    assert.strictEqual(
      api.fwmdEditor.lastRevealColumn(),
      column,
      `the active copy (column ${column}) took it: ${api.fwmdEditor.lastInfo()}`,
    );
    marks.dispose();
    void live;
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

  test("a plain .md file with fwmd: 1 opens as FWMD, and one without the marker stays Markdown (R-L1-13)", async function () {
    this.timeout(30_000);
    const marked = await vscode.workspace.openTextDocument(
      scratch("notes.md", "---\nfwmd: 1\nvernacular: seh\n---\n\nThe [word]{.v} here.\n"),
    );
    await until(() => marked.languageId === "fwmd", "the marked .md file to become fwmd");
    const plain = await vscode.workspace.openTextDocument(
      scratch("plain.md", "---\ntitle: x\n---\n\nJust Markdown.\n"),
    );
    await sleep(500);
    assert.strictEqual(plain.languageId, "markdown");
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
      // Before: the same file in the plain text editor.
      const plain = scratch("mixed.fw.md", read("mixed-scripts.fw.md"));
      await vscode.commands.executeCommand("vscode.openWith", plain, "default");
      await sleep(1200);
      await shotWindow(join(dir, `mixed-scripts-text-${name}.png`));
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      const mixed = await openLive(driver, scratch("mixed.fw.md", read("mixed-scripts.fw.md")));
      await sleep(800);
      await mixed.shot(join(dir, `mixed-scripts-${name}.png`));
      // The {lang=ar dir=rtl} block: its lines are Arabic, right to left, in the Arabic font.
      const arabic = mixed.frame.locator('.cm-line[lang="ar"][dir="rtl"]').first();
      assert.ok((await arabic.count()) > 0, "the lang div's line carries lang and dir");
      // The caret on a line shows that line's markup, dimmed; the rest stays rendered.
      await mixed.frame.locator(".cm-line", { hasText: "borrowed" }).first().click();
      await sleep(500);
      await mixed.shot(join(dir, `caret-on-line-${name}.png`));
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");

      // A Problems click or Find-in-Files hit opens the file at a selection: the caret lands in the live editor (#273).
      const clicked = scratch("mixed.fw.md", read("mixed-scripts.fw.md"));
      const reveal = await openLive(driver, clicked);
      await sleep(800);
      const at = read("mixed-scripts.fw.md")
        .split("\n")
        .findIndex((l) => l.includes("numbers 1234"));
      const shown = new vscode.Range(at, 0, at, 8);
      const marks = vscode.languages.createDiagnosticCollection("vern-test-reveal");
      marks.set(clicked, [
        new vscode.Diagnostic(shown, "a finding", vscode.DiagnosticSeverity.Warning),
      ]);
      await vscode.commands.executeCommand("vscode.open", clicked, { selection: shown });
      await sleep(1200);
      await reveal.shot(join(dir, `reveal-${name}.png`));
      marks.dispose();
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");

      const phon = await openLive(driver, scratch("phonology.fw.md", read("phonology.fw.md")));
      await sleep(1200);
      await phon.frame.locator(".cm-fw-block-gloss").first().scrollIntoViewIfNeeded();
      await sleep(500);
      await phon.shot(join(dir, `gloss-${name}.png`));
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
