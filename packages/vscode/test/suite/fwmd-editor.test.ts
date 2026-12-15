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
    // DIAG: renderer (workbench) CPU profile + ping, and the webview frame's own session when it is out of process.
    const wcdp = await driver.page.context().newCDPSession(driver.page);
    await wcdp.send("Profiler.enable");
    await wcdp.send("Profiler.setSamplingInterval", { interval: 1000 });
    await wcdp.send("Profiler.start");
    const dt0 = Date.now();
    let pinging = true;
    const pinger = (async () => {
      while (pinging) {
        await sleep(3000);
        const p0 = Date.now();
        let ping = "timeout";
        try {
          await Promise.race([driver.page.evaluate(() => 1), sleep(8000).then(() => { throw new Error("t"); })]);
          ping = `${Date.now() - p0}ms`;
        } catch {}
        console.log(`DIAGPING t=${Date.now() - dt0}ms ping=${ping}`);
      }
    })();
    const summarise = (label: string, profile: { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[]; samples: number[]; timeDeltas: number[] }) => {
      const self = new Map<number, number>();
      for (const [i, id] of profile.samples.entries()) self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0));
      const byName = new Map<string, number>();
      const byUrl = new Map<string, number>();
      for (const n of profile.nodes) {
        const us = self.get(n.id) ?? 0;
        const u = n.callFrame.url.replace(/\?.*/, "").split("/").slice(-3).join("/");
        const k = `${n.callFrame.functionName || "(anon)"} ${u}:${n.callFrame.lineNumber}`;
        byName.set(k, (byName.get(k) ?? 0) + us);
        byUrl.set(u || "(native)", (byUrl.get(u || "(native)") ?? 0) + us);
      }
      const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, us]) => `${Math.round(us / 1000)}ms ${k}`);
      // inclusive times and call chains (node ids -> parents)
      const pn = profile.nodes as unknown as { id: number; children?: number[]; callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number } }[];
      const parent = new Map<number, number>();
      for (const n of pn) for (const c of n.children ?? []) parent.set(c, n.id);
      const incl = new Map<number, number>();
      for (const [id, us] of self) {
        let cur: number | undefined = id;
        const seen = new Set<number>();
        while (cur !== undefined && !seen.has(cur)) {
          seen.add(cur);
          incl.set(cur, (incl.get(cur) ?? 0) + us);
          cur = parent.get(cur);
        }
      }
      const byId = new Map(pn.map((n) => [n.id, n]));
      const nm = (id: number) => {
        const n = byId.get(id);
        return n ? `${n.callFrame.functionName || "(anon)"}@${n.callFrame.url.split("/").slice(-1)[0]?.slice(0, 20)}:${n.callFrame.lineNumber}:${n.callFrame.columnNumber}` : "?";
      };
      const topIncl = [...incl].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([id, us]) => `${Math.round(us / 1000)}ms incl ${nm(id)}`);
      console.log(`DIAGPROF ${label} INCL ${JSON.stringify(topIncl)}`);
      const topSelf = [...self].sort((a, b) => b[1] - a[1]).slice(0, 4);
      for (const [id, us] of topSelf) {
        const chain: string[] = [];
        let cur: number | undefined = id;
        for (let i = 0; i < 25 && cur !== undefined; i++) {
          chain.push(nm(cur));
          cur = parent.get(cur);
        }
        console.log(`DIAGPROF ${label} CHAIN ${Math.round(us / 1000)}ms ${JSON.stringify(chain)}`);
      }
      console.log(`DIAGPROF ${label} BYURL ${JSON.stringify(top(byUrl, 8))}`);
      console.log(`DIAGPROF ${label} TOP ${JSON.stringify(top(byName, 25))}`);
    };
    const diagDump = async () => {
      pinging = false;
      try {
        const { profile } = (await Promise.race([wcdp.send("Profiler.stop"), sleep(90_000).then(() => { throw new Error("stop timeout"); })])) as { profile: Parameters<typeof summarise>[1] };
        summarise("workbench", profile);
      } catch (e) {
        console.log(`DIAGPROF stop failed ${e}`);
      }
      const bs = await driver.browser.newBrowserCDPSession();
      const { targetInfos } = (await bs.send("Target.getTargets")) as { targetInfos: { type: string; url: string }[] };
      console.log(`DIAGTARGETS ${JSON.stringify(targetInfos.map((t) => `${t.type} ${t.url.slice(0, 60)}`))}`);
      for (const f of driver.page.frames()) {
        if (!f.url().includes("vscode-webview")) continue;
        try {
          const n = await Promise.race([f.evaluate(() => document.querySelectorAll(".cm-line").length), sleep(8000).then(() => -1)]);
          console.log(`DIAGFRAME ${f.url().slice(-40)} cm-lines=${n}`);
        } catch (e) {
          console.log(`DIAGFRAME eval failed ${e}`);
        }
      }
    };
    // DIAG2: profile the webview's own process (an out-of-process iframe), from when its frame appears.
    type WProf = { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[]; samples: number[]; timeDeltas: number[] };
    let wvSession: Awaited<ReturnType<ReturnType<typeof driver.page.context>["newCDPSession"]>> | undefined;
    const wvStarted = (async () => {
      for (let i = 0; i < 600 && !wvSession; i++) {
        await sleep(100);
        const inner = driver.page.frames().find((x) => x.url().includes("vscode-webview") && x.url().includes("fake.html"));
        const f = inner?.parentFrame();
        if (!f) continue;
        try {
          const ss = await driver.page.context().newCDPSession(f);
          await ss.send("Profiler.enable");
          await ss.send("Profiler.setSamplingInterval", { interval: 1000 });
          await ss.send("Profiler.start");
          wvSession = ss;
          console.log(`DIAGWV profiler started at ${Date.now() - dt0}ms`);
        } catch (e) {
          console.log(`DIAGWV session failed ${e}`);
          return;
        }
      }
    })();
    const wvDump = async (label: string, restart: boolean) => {
      await wvStarted;
      if (!wvSession) return console.log("DIAGWV no session");
      try {
        const { profile } = (await Promise.race([wvSession.send("Profiler.stop"), sleep(120_000).then(() => { throw new Error("wv stop timeout"); })])) as { profile: WProf };
        summarise(`webview-${label}`, profile);
        if (restart) await wvSession.send("Profiler.start");
      } catch (e) {
        console.log(`DIAGWV stop failed ${e}`);
      }
    };
    try {
      live = await openLive(driver, scratch("huge.fw.md", chunks.join("\n")));
      console.log(`DIAG openLive ok at ${Date.now() - dt0}ms`);
      await wvDump("open", true);
    } catch (e) {
      await wvDump("open-failed", false);
      console.log(`DIAG openLive failed at ${Date.now() - dt0}ms`);
      // let the stall run for a minute so the profile covers the unresponsive stretches
      await sleep(60_000);
      await diagDump();
      await pinger;
      await report();
      throw e;
    }
    await diagDump();
    await report();
    await installLatencyProbe(live);
    await live.focusEditor();
    await driver.page.keyboard.press("Control+Home");
    await driver.page.keyboard.press("PageDown");
    const hostMs: number[] = [];
    // The test runs in the extension host: a timer that fires late is the host being blocked ("unresponsive" in VS Code).
    let beat = performance.now();
    let worstGap = 0;
    const heart = setInterval(() => {
      const now = performance.now();
      worstGap = Math.max(worstGap, now - beat - 50);
      beat = now;
    }, 50);
    try {
      for (const ch of "the quick fox") {
        const before = live.doc.version;
        const k0 = Date.now();
        await driver.page.keyboard.type(ch);
        const t0 = performance.now();
        await until(() => live.doc.version > before, "the key to reach the document", 60_000);
        console.log(`DIAGKEY ${ch} typeAwait=${t0 - 0 > 0 ? Date.now() - k0 : 0}ms`);
        hostMs.push(performance.now() - t0);
        await sleep(25);
        await wvDump("after-first-key", false);
        throw new Error("DIAG stop after first key");
      }
    } catch (e) {
      throw e;
    }
    await wvDump("typing-ok", false);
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
    const hostBlockedMs = Math.round(worstGap);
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
