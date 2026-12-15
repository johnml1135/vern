import * as assert from "node:assert";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { takeScreenshot } from "./screenshot.ts";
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
    const w = window as unknown as {
      __lat: number[];
      __timers: { late: number[]; hidden: boolean };
    };
    w.__lat = [];
    // #439: how late a 50 ms timer fires in the page, and whether the page is ever hidden (a throttled page fires on a 1 s tick).
    w.__timers = { late: [], hidden: false };
    let beat = performance.now();
    setInterval(() => {
      const now = performance.now();
      w.__timers.late.push(now - beat - 50);
      beat = now;
      if (document.visibilityState !== "visible") w.__timers.hidden = true;
    }, 50);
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

/** Logs the page timer probe after a typing test (#439): PAGETIMERS {worstMs, late100, hidden}. */
async function logPageTimers(live: OpenLive, label: string): Promise<void> {
  const t = await live.frame.evaluate(
    () => (window as unknown as { __timers: { late: number[]; hidden: boolean } }).__timers,
  );
  const worstMs = Math.round(Math.max(0, ...t.late));
  const late100 = t.late.filter((l) => l > 100).length;
  console.log(`PAGETIMERS ${JSON.stringify({ label, worstMs, late100, hidden: t.hidden })}`);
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
    // In view and staying there: what the page decorates and measures around the new view settles after the reveal and
    // moved the line off the top on a slow host (#424), so the line must be in view twice, a settling time apart.
    const inView = async () => {
      const { box, scroller } = await placed();
      return (
        !!box &&
        !!scroller &&
        box.y >= scroller.y &&
        box.y + box.height <= scroller.y + scroller.height
      );
    };
    let seen = await placed();
    await until(
      async () => {
        seen = await placed();
        return inView();
      },
      `the line in view (last: ${JSON.stringify(seen)})`,
      8_000,
    );
    await sleep(2_000);
    seen = await placed();
    assert.ok(
      await inView(),
      `the line stayed in view after the page settled (${JSON.stringify(seen)})`,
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
    // Double-clicking a finding later selects exactly its range: the editor was opened on purpose and stays.
    await sleep(1500);
    const mine = textEditorsOf()[0];
    assert.ok(mine);
    mine.selection = new vscode.Selection(range.start, range.end);
    await sleep(1000);
    assert.strictEqual(textEditorsOf().length, 1, "a double-click on a finding does not move it");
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

  test("unsaved typing in the live editor survives a Problems click, a double-click on a finding and Open With Text Editor (#387)", async function () {
    this.timeout(120_000);
    const text = bigGuide();
    const lines = text.split("\n");
    const wanted = lines.findIndex((l, i) => i >= 40 && /^[A-Za-z][^|\\`]{30,}$/.test(l));
    const uri = scratch("dirty.fw.md", text);
    const live = await openLive(driver, uri);
    await live.focusEditor();
    await driver.page.keyboard.press("Control+End");
    const typed = "UNSAVEDTYPING387";
    await driver.page.keyboard.type(typed);
    await until(() => live.doc.getText().includes(typed), "typing in the page");
    await whenDocument(live.doc, () => live.doc.isDirty, "the typing to make the document dirty");
    const textEditorsOf = () =>
      vscode.window.visibleTextEditors.filter((e) => e.document.uri.toString() === uri.toString());
    const intact = async (what: string) => {
      assert.ok(live.doc.getText().includes(typed), `${what}: the typed text is in the document`);
      assert.ok(live.doc.isDirty, `${what}: the document is still dirty`);
      assert.strictEqual(
        vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString())?.getText(),
        live.doc.getText(),
        `${what}: one document`,
      );
    };
    const word = lines[wanted]?.trim().split(/\s+/)[0] ?? "";
    const start = (lines[wanted] ?? "").indexOf(word);
    const range = new vscode.Range(wanted, start, wanted, start + word.length);
    const marks = vscode.languages.createDiagnosticCollection("vern-test-dirty");
    marks.set(uri, [new vscode.Diagnostic(range, "a finding", vscode.DiagnosticSeverity.Warning)]);
    try {
      // 1. A Problems click.
      await vscode.commands.executeCommand("vscode.open", uri, { selection: range });
      await sleep(3000);
      await intact("after a Problems click");
      assert.strictEqual(textEditorsOf().length, 0, "no text editor was left open");
      assert.ok(
        api.fwmdEditor.authorityText(uri)?.includes(typed),
        "the page's copy of the document still has the typing",
      );
      // 2. A second click on the same row (a double-click).
      await vscode.commands.executeCommand("vscode.open", uri, { selection: range });
      await sleep(3000);
      await intact("after a second click");
      // 3. Open With > Text Editor, then back.
      await vscode.commands.executeCommand("vern.fwmd.openText", uri);
      await until(() => textEditorsOf().length === 1, "the text editor opened by request");
      await sleep(1500);
      await intact("after Open With Text Editor");
      // Not closed here: VS Code itself discards unsaved typing when the last text editor of a document is closed
      // without a choice (the cause of #387), and asks the person first when they close it by hand.
    } finally {
      marks.dispose();
    }
    await vscode.commands.executeCommand("workbench.action.files.revert");
  });

  /** Types into a Guide in the live editor, clicks a Problems row the way `open` says, and checks #399. */
  async function dirtyProblemsClick(
    file: string,
    typed: string,
    open: { viewColumn?: vscode.ViewColumn; preview?: boolean },
  ) {
    const text = bigGuide();
    const lines = text.split("\n");
    const wanted = lines.findIndex((l, i) => i >= 40 && /^[A-Za-z][^|\\`]{30,}$/.test(l));
    const uri = scratch(file, text);
    const live = await openLive(driver, uri);
    await live.focusEditor();
    await driver.page.keyboard.press("Control+End");
    await driver.page.keyboard.type(typed);
    await until(() => live.doc.getText().includes(typed), "typing in the page");
    await whenDocument(live.doc, () => live.doc.isDirty, "the typing to make the document dirty");
    const textTabs = () =>
      vscode.window.tabGroups.all
        .flatMap((g) => g.tabs)
        .filter(
          (t) =>
            t.input instanceof vscode.TabInputText && t.input.uri.toString() === uri.toString(),
        );
    const word = lines[wanted]?.trim().split(/\s+/)[0] ?? "";
    const start = (lines[wanted] ?? "").indexOf(word);
    const range = new vscode.Range(wanted, start, wanted, start + word.length);
    const marks = vscode.languages.createDiagnosticCollection("vern-test-399");
    marks.set(uri, [new vscode.Diagnostic(range, "a finding", vscode.DiagnosticSeverity.Warning)]);
    try {
      await vscode.commands.executeCommand("vscode.open", uri, { selection: range, ...open });
      await sleep(3000);
      // What the person does with a text tab they find: bring it up and close it. VS Code's save prompt is
      // answered "Don't Save" in this host (it never shows a dialog under test), which is the worst answer.
      let closed = 0;
      for (const tab of textTabs()) {
        await vscode.window.showTextDocument(live.doc, {
          viewColumn: tab.group.viewColumn,
          preserveFocus: false,
        });
        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
        closed++;
      }
      await sleep(1500);
      assert.ok(
        live.doc.getText().includes(typed),
        `closing the text tab by hand kept the typing (${closed} text tab(s) closed by hand)`,
      );
      assert.ok(live.doc.isDirty, "the document is still dirty");
      assert.ok(
        api.fwmdEditor.authorityText(uri)?.includes(typed),
        "the page's copy of the document still has the typing",
      );
      assert.strictEqual(closed, 0, "a Problems click left no text tab to close");
      assert.strictEqual(textTabs().length, 0, "no text tab is open for the Guide");
      if (open.viewColumn !== undefined) {
        assert.ok(
          liveTabs(uri).some((t) => t.group.viewColumn === open.viewColumn),
          "a live copy is open in the group the text tab was in",
        );
        assert.strictEqual(
          api.fwmdEditor.lastRevealColumn(),
          open.viewColumn,
          "the reveal went to the live copy in that group",
        );
      }
    } finally {
      marks.dispose();
    }
    await vscode.commands.executeCommand("workbench.action.files.revert");
  }
  const liveTabs = (uri: vscode.Uri) =>
    vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter(
        (t) =>
          t.input instanceof vscode.TabInputCustom &&
          t.input.viewType === "vern.fwmdLive" &&
          t.input.uri.toString() === uri.toString(),
      );

  test("a Problems click on a Guide with unsaved typing leaves no text tab, and closing a text tab by hand keeps the typing (#399)", async function () {
    this.timeout(120_000);
    await dirtyProblemsClick("dirty399.fw.md", "UNSAVEDTYPING399", {});
  });

  test("the same click when the text tab opens as a preview tab (#399)", async function () {
    this.timeout(120_000);
    await dirtyProblemsClick("dirty399p.fw.md", "UNSAVEDPREVIEW399", { preview: true });
  });

  test("the same click when the text tab opens in another group than the live editor: the reveal goes to the live copy there (#399)", async function () {
    this.timeout(120_000);
    await dirtyProblemsClick("dirty399g.fw.md", "UNSAVEDGROUP399", {
      viewColumn: vscode.ViewColumn.Two,
    });
    // Leave one group for the tests that follow.
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.commands.executeCommand("workbench.action.editorLayoutSingle");
    await sleep(1500);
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
      await logPageTimers(live, label);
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

  test("on a real-sized Guide every table, query, claim and show card is plain DOM with the preview's markup, and none builds a React root (#390)", async function () {
    this.timeout(120_000);
    const body = bigGuide();
    const live = await openLive(driver, scratch("cards.fw.md", body));
    const seen = new Map<string, number>();
    const react = new Set<string>();
    const lineCount = body.split("\n").length;
    // Scroll the whole 1,650-line Guide a screen at a time and read every card the page draws on the way.
    for (let top = 0, step = 0; step < 400; step++) {
      const at = await live.frame.evaluate((y) => {
        const scroller = document.querySelector(".cm-scroller") as HTMLElement;
        scroller.scrollTop = y;
        return { max: scroller.scrollHeight - scroller.clientHeight, h: scroller.clientHeight };
      }, top);
      await sleep(60);
      const cards = await live.frame.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".cm-fw-block")].map((c) => ({
          kind: c.className.replace("cm-fw-block cm-fw-block-", ""),
          inner: c.querySelector(
            "table.vern-guide-table, section.vern-guide-card, figure.vern-guide-gloss",
          )?.tagName,
          react: [c, ...c.querySelectorAll<HTMLElement>("*")].some((e) =>
            Object.keys(e).some((k) => k.startsWith("__react")),
          ),
          text: c.textContent ?? "",
        })),
      );
      for (const c of cards) {
        seen.set(c.kind, (seen.get(c.kind) ?? 0) + 1);
        assert.ok(c.inner, `a ${c.kind} card draws its element: ${c.text.slice(0, 60)}`);
        if (c.react) react.add(c.kind);
      }
      if (top >= at.max) break;
      top += Math.max(200, at.h - 100);
    }
    metric("cards-1650", { lines: lineCount, ...Object.fromEntries(seen) });
    assert.deepStrictEqual([...react], [], "no card has a React root");
    for (const kind of ["gloss", "table", "fence"])
      assert.ok((seen.get(kind) ?? 0) > 0, `the scroll met ${kind} cards (${[...seen.keys()]})`);
    assert.deepStrictEqual(api.fwmdEditor.pageErrors(), [], "page errors");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  test("a Guide of about 5 MB opens, types without lag, shows a partial note only while it is still being read, and decorates the part scrolled to (#264)", async function () {
    this.timeout(300_000);
    // Public text repeated as records: the three public guides, each copy with its own record path.
    const parts = ["export-small.fw.md", "mixed-scripts.fw.md", "phonology.fw.md"].map(read);
    const chunks: string[] = [];
    let size = 0;
    for (let i = 0; size < 5_000_000; i++) {
      const part = (parts[i % parts.length] ?? "").replace(
        /record: "[^"]*"/g,
        `record: "/lists/GDR/GDR-${i}"`,
      );
      chunks.push(part);
      size += part.length + 1;
    }
    // A CPU profile of the extension host while the file opens: the test runs in the host, so it can profile itself.
    const inspector = await import("node:inspector");
    const prof = new inspector.Session();
    prof.connect();
    const post = <T>(m: string, p?: object) =>
      new Promise<T>((res, rej) => prof.post(m, p, (e, r) => (e ? rej(e) : res(r as T))));
    await post("Profiler.enable");
    await post("Profiler.start");
    const report = async () => {
      const { profile } = await post<{
        profile: {
          nodes: {
            id: number;
            callFrame: { functionName: string; url: string; lineNumber: number };
          }[];
          samples: number[];
          timeDeltas: number[];
        };
      }>("Profiler.stop");
      const self = new Map<number, number>();
      for (const [i, id] of profile.samples.entries())
        self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0));
      const byName = new Map<string, number>();
      for (const n of profile.nodes) {
        const k = `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").slice(-2).join("/")}:${n.callFrame.lineNumber}`;
        byName.set(k, (byName.get(k) ?? 0) + (self.get(n.id) ?? 0));
      }
      const top = [...byName].sort((a, b) => b[1] - a[1]).slice(0, 15);
      console.log(
        `HOSTPROFILE ${JSON.stringify(top.map(([k, us]) => `${Math.round(us / 1000)}ms ${k}`))}`,
      );
      prof.disconnect();
    };
    let live: Awaited<ReturnType<typeof openLive>>;
    try {
      live = await openLive(driver, scratch("huge.fw.md", chunks.join("\n")));
    } catch (e) {
      await report();
      throw e;
    }
    await installLatencyProbe(live);
    await live.focusEditor();
    await driver.page.keyboard.press("Control+Home");
    await driver.page.keyboard.press("PageDown");
    const hostMs: number[] = [];
    // Typing starts at once, while the first whole-Guide read may still be running: the read is then cancelled in the worker (#433).
    const readingAtFirstKey = api.guide.checking(live.doc);
    // The test runs in the extension host: a timer that fires late is the host being blocked ("unresponsive" in VS Code).
    let beat = performance.now();
    let worstGap = 0;
    const heart = setInterval(() => {
      const now = performance.now();
      worstGap = Math.max(worstGap, now - beat - 50);
      beat = now;
    }, 50);
    for (const ch of "the quick fox") {
      const before = live.doc.version;
      await driver.page.keyboard.type(ch);
      const t0 = performance.now();
      await until(() => live.doc.version > before, "the key to reach the document", 60_000);
      hostMs.push(performance.now() - t0);
      await sleep(25);
    }
    const keyMs = await live.frame.evaluate(() => (window as unknown as { __lat: number[] }).__lat);
    // The idle refresh reads the whole Guide, in a worker: the host must stay free while it does.
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("no diagnostics after the typing")), 120_000);
      const sub = vscode.languages.onDidChangeDiagnostics((e) => {
        if (!e.uris.some((u) => u.toString() === live.doc.uri.toString())) return;
        clearTimeout(t);
        sub.dispose();
        resolve();
      });
    });
    clearInterval(heart);
    // The profile covers the open and the typing: where the host's time went while keys waited for the document.
    await report();
    console.log(`KEYSMS ${JSON.stringify(hostMs.map(Math.round))}`);
    await logPageTimers(live, "generated-1mb");
    const reads = api.guide.largeReads();
    console.log(`LARGEREADS ${JSON.stringify(reads)}`);
    const hostBlockedMs = Math.round(worstGap);
    await driver.page.keyboard.press("Control+Home");
    // The host numbers the examples from its one read and the page draws them (the page never parses): a number is on a card at the top, where the first example is.
    await live.frame.waitForFunction(
      () => /\(\d+[a-z]?\)/.test(document.querySelector(".cm-content")?.textContent ?? ""),
      undefined,
      { timeout: 120_000, polling: 500 },
    );
    // Jump to the far end: the preview there waits for the parse, says so, and then finishes.
    await driver.page.keyboard.press("Control+End");
    // The note shows while the far end is being read: take its picture (light and dark) when it does.
    const noted = await live.frame
      .waitForSelector(".cm-fw-partial-note", { timeout: 8_000 })
      .then(() => true)
      .catch(() => false);
    if (noted) await takeScreenshot("live-guide-large-note", { theme: "both", settleMs: 300 });
    await live.frame.waitForFunction(
      () =>
        document.querySelector(".cm-fw-partial-note") === null &&
        document.querySelectorAll(".cm-fw-card, .cm-fw-field-edge, .cm-fw-h2, .cm-fw-h3").length >
          0,
      undefined,
      { timeout: 120_000, polling: 500 },
    );
    metric("generated-1mb", {
      bytes: size,
      hostBlockedWhileTypingMs: hostBlockedMs,
      openMs: Math.round(live.openMs),
      pageKeyMedianMs: Math.round(median(keyMs) * 10) / 10,
      pageKeyP95Ms: Math.round(p95(keyMs) * 10) / 10,
      keyToDocumentMedianMs: Math.round(median(hostMs)),
      keyToDocumentP95Ms: Math.round(p95(hostMs)),
    });
    // Typing must never stall the host: each key reaches the document at once and no whole-document work runs between keys (#264).
    assert.ok(median(hostMs) < 1_000, `median key to document ${median(hostMs)} ms`);
    assert.ok(p95(hostMs) < 2_000, `p95 key to document ${p95(hostMs)} ms`);
    assert.ok(
      hostBlockedMs < 250,
      `the extension host was blocked ${hostBlockedMs} ms while typing`,
    );
    // A read that typing made stale is cancelled in the worker: the host never decodes a superseded read (#433).
    assert.strictEqual(
      reads.staleDecoded,
      0,
      `the host decoded ${reads.staleDecoded} superseded reads`,
    );
    assert.ok(live.openMs < 20_000, `opened in ${live.openMs} ms`);
    assert.ok(median(keyMs) < 150, `median keystroke ${median(keyMs)} ms in the page`);
    assert.deepStrictEqual(api.fwmdEditor.pageErrors(), [], "page errors");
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
      for (const [card, selector] of [
        ["table", ".cm-fw-block-table"],
        ["claim", ".vern-guide-card[data-kind='motif-claim']"],
      ] as const) {
        await phon.frame.locator(selector).first().scrollIntoViewIfNeeded();
        await sleep(500);
        await phon.shot(join(dir, `${card}-card-${name}.png`));
      }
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
