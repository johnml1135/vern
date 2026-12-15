import * as assert from "node:assert";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { canonicalize, parse, serialize } from "@vern/fwmd";
import * as vscode from "vscode";
import type { VernApi } from "../../src/extension.ts";
import { takeScreenshot } from "../suite/screenshot.ts";
import { openLive, WebviewDriver } from "../suite/webview-driver.ts";

// #263 slice 2: list bullets, local pictures and hidden custom-style fences in the live Guide editor, on the sample's own
// 1,650-line Guide with a structure section added. The page draws them; the file's text is never changed by drawing,
// and an edit made in a list is the canonical fwmd the text editor would write. Pictures: docs/walkthroughs/live-structure.md.
const manifestPath = process.env.VERN_INTEGRATION_MANIFEST;
const manifest: { workspace: string; guide: string } | undefined = manifestPath
  ? JSON.parse(readFileSync(manifestPath, "utf8"))
  : undefined;

/** The names under a folder, two levels deep: what a test compares to show nothing was added. */
const readdirNames = (dir: string): string[] =>
  readdirSync(dir, { recursive: true }).map(String).sort();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A small PNG of a hut on a hill, made here so the test needs no binary file in the repository. */
function hutPng(w = 240, h = 140): Buffer {
  const crc = (buf: Buffer) => {
    let c = ~0;
    for (const b of buf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), 8 + data.length);
    return out;
  };
  const rows: number[] = [];
  for (let y = 0; y < h; y++) {
    rows.push(0);
    for (let x = 0; x < w; x++) {
      let px = y > h * 0.7 ? [92, 140, 70] : [150, 200, 235];
      if (x > 80 && x < 160 && y > 70 && y < 110) px = [160, 110, 60];
      if (
        y <= 70 &&
        y > 70 - (x > 70 && x < 170 ? 45 - Math.abs(x - 120) * 0.9 : 0) &&
        x > 70 &&
        x < 170
      )
        px = [120, 50, 40];
      rows.push(...px);
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(Buffer.from(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

suite("vern live editor lists, pictures and styled divs on the sample Guide (#263)", () => {
  test("bullets, a local picture and hidden fences are drawn, the text is untouched, and an edit in a list is canonical", async function () {
    this.timeout(600_000);
    if (!manifest) {
      if (process.env.CI) assert.fail("VERN_INTEGRATION_MANIFEST is not set");
      return this.skip();
    }
    const original = readFileSync(join(manifest.workspace, manifest.guide), "utf8");
    assert.ok(original.split("\n").length >= 1600, "the sample Guide is the real-sized one");
    const dir = mkdtempSync(join(manifest.workspace, "guide-structure-"));
    mkdirSync(join(dir, "pictures"));
    writeFileSync(join(dir, "pictures", "hut.png"), hutPng());
    // A real picture file one folder above the workspace: `../../` reaches it, and the host must refuse it.
    const outsideName = `vern-outside-263-${Date.now()}.png`;
    const outsideFile = join(manifest.workspace, "..", outsideName);
    writeFileSync(outsideFile, hutPng());
    const tail = [
      "## Structure drawn in the live editor",
      "",
      "The caret rests on this line, so every marker below is hidden.",
      "",
      "- First item of the list",
      "- Second item of the list",
      "* A starred item",
      "1. A numbered item",
      "",
      "![A hut on a hill](pictures/hut.png)",
      "",
      "![Missing picture](pictures/gone.png)",
      "",
      `![Outside picture](../../${outsideName})`,
      "",
      "![Remote picture](https://example.invalid/never-fetched.png)",
      "",
      "::: {custom-style=Quote}",
      "A quoted paragraph in a styled div.",
      ":::",
      "",
      "Closing words.",
      "",
    ].join("\n");
    const text = `${original.trimEnd()}\n\n${tail}`;
    assert.strictEqual(
      serialize(parse(text)),
      text,
      "the Guide with the section is canonical fwmd",
    );
    const file = join(dir, "structure.fw.md");
    writeFileSync(file, text);

    const driver = await WebviewDriver.connect();
    try {
      const live = await openLive(driver, vscode.Uri.file(file));
      // Long tasks while the whole Guide scrolls past (the 1,650-line page keeps its markup cheap).
      await live.frame.evaluate(() => {
        const w = window as unknown as { __long: number[] };
        w.__long = [];
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) w.__long.push(e.duration);
        }).observe({ entryTypes: ["longtask"] });
      });
      await live.frame.evaluate(async () => {
        const s = document.querySelector(".cm-scroller") as HTMLElement;
        for (let y = 0; y < s.scrollHeight; y += 700) {
          s.scrollTop = y;
          await new Promise((r) => setTimeout(r, 25));
        }
      });
      const long = await live.frame.evaluate(
        () => (window as unknown as { __long: number[] }).__long,
      );
      const worst = Math.max(0, ...long);
      console.log(
        `[live-structure] long tasks while scrolling the Guide: ${long.length}, longest ${worst.toFixed(0)} ms`,
      );
      assert.ok(worst < 400, `no long task over 400 ms while the Guide scrolls, longest ${worst}`);
      // The caret goes to the section's own line, which is neither a list item, a picture nor a fence: scroll to the
      // end and click it, as a person does.
      const frame = live.frame;
      await frame.evaluate(() => {
        const s = document.querySelector(".cm-scroller") as HTMLElement;
        s.scrollTop = s.scrollHeight;
      });
      await sleep(1500);
      await frame
        .locator(".cm-line", { hasText: "The caret rests on this line" })
        .click({ force: true, timeout: 60_000, position: { x: 30, y: 5 } });
      await sleep(1500);

      const bullets = await frame.locator(".cm-fw-bullet").count();
      assert.ok(bullets >= 3, `the three dash and star items are bullets, saw ${bullets}`);
      const hut = frame.locator(".cm-fw-picture img[alt='A hut on a hill']");
      await hut.waitFor({ state: "attached", timeout: 30_000 });
      const size = await hut.evaluate((e: HTMLImageElement) => ({
        w: e.naturalWidth,
        h: e.naturalHeight,
      }));
      assert.deepStrictEqual(size, { w: 240, h: 140 }, "the local file is drawn at its size");
      await frame
        .locator(".cm-fw-picture-missing", { hasText: "pictures/gone.png" })
        .waitFor({ state: "attached", timeout: 30_000 });
      assert.strictEqual(
        await frame.locator(".cm-fw-picture img[src*='invalid']").count(),
        0,
        "a remote address is never given to an image",
      );
      await frame
        .locator(".cm-fw-picture-missing", { hasText: "outside the workspace" })
        .waitFor({ state: "attached", timeout: 30_000 });
      assert.strictEqual(
        await frame.locator(".cm-fw-picture img").count(),
        1,
        "only the picture inside the workspace is an image",
      );
      const shown = await frame.locator(".cm-content").innerText();
      assert.ok(
        !shown.includes("custom-style"),
        "the styled div's fences are hidden off the caret",
      );
      assert.ok(shown.includes("A quoted paragraph in a styled div."), "its text is shown");
      // #414: the hidden opening fence shows the style's name as a label that is not part of the text.
      const label = frame.locator(".cm-fw-fence-label", { hasText: "Quote" });
      await label.waitFor({ state: "attached", timeout: 30_000 });
      assert.strictEqual(await label.getAttribute("aria-label"), "Style: Quote");
      assert.strictEqual(
        await frame.locator(".cm-fw-fence-label").count(),
        1,
        "one label, on the opening fence",
      );
      assert.ok(
        shown.includes("![Remote picture](https://example.invalid"),
        "a remote picture stays source",
      );
      assert.strictEqual(live.doc.getText(), text, "drawing changed nothing in the file");
      await takeScreenshot("live-structure", { theme: "both", settleMs: 1200 });

      // An edit in a list: Enter on an item continues the list, the typed words land, and the file is canonical.
      const item = frame.locator(".cm-line", { hasText: "Second item of the list" });
      await item.click({ force: true, timeout: 60_000 });
      await driver.page.keyboard.press("End");
      await driver.page.keyboard.press("Enter");
      await driver.page.keyboard.type("Third item typed here");
      const deadline = Date.now() + 20_000;
      while (!live.doc.getText().includes("- Third item typed here") && Date.now() < deadline)
        await sleep(100);
      const after = live.doc.getText();
      assert.ok(
        after.includes("- Second item of the list\n- Third item typed here\n* A starred item"),
        `the new item is a \`- \` line under the item it continues; the section reads ${JSON.stringify(after.slice(after.indexOf("## Structure"), after.indexOf("## Structure") + 400))}`,
      );
      assert.strictEqual(serialize(parse(after)), after, "the edited Guide is canonical fwmd");
      await sleep(1500);
      await takeScreenshot("live-structure-reveal", { theme: "both", settleMs: 1200 });

      // Backspace and Delete next to a hidden fence do what a plain text editor does, and undo puts the text back.
      const beforeKeys = live.doc.getText();
      await frame
        .locator(".cm-line", { hasText: "A quoted paragraph in a styled div." })
        .click({ force: true, timeout: 60_000 });
      await driver.page.keyboard.press("Home");
      await driver.page.keyboard.press("Backspace");
      const joined = beforeKeys.replace(
        "::: {custom-style=Quote}\nA quoted",
        "::: {custom-style=Quote}A quoted",
      );
      const cutDeadline = Date.now() + 20_000;
      while (live.doc.getText() !== joined && Date.now() < cutDeadline) await sleep(100);
      assert.strictEqual(
        live.doc.getText(),
        joined,
        "Backspace under a hidden fence only joins the two lines",
      );
      await vscode.commands.executeCommand("undo");
      const undoDeadline = Date.now() + 20_000;
      while (live.doc.getText() !== beforeKeys && Date.now() < undoDeadline) await sleep(100);
      assert.strictEqual(live.doc.getText(), beforeKeys, "undo restores the text");
    } finally {
      rmSync(outsideFile, { force: true });
      await driver.close();
    }
  });

  test("Insert picture writes ![alt](relative path) at the caret, copies nothing, and refuses a file outside the workspace (#413)", async function () {
    this.timeout(600_000);
    if (!manifest) {
      if (process.env.CI) assert.fail("VERN_INTEGRATION_MANIFEST is not set");
      return this.skip();
    }
    const ext = vscode.extensions.getExtension<VernApi>("johnml1135.vern");
    assert.ok(ext);
    const api = await ext.activate();
    const dir = mkdtempSync(join(manifest.workspace, "guide-insert-picture-"));
    mkdirSync(join(dir, "pictures"));
    writeFileSync(join(dir, "pictures", "hut on hill.png"), hutPng());
    const outsideName = `vern-outside-413-${Date.now()}.png`;
    const outsideFile = join(manifest.workspace, "..", outsideName);
    writeFileSync(outsideFile, hutPng());
    const head = "---\nfwmd: 1\nvernacular: ta\nanalysis: en\n---\n\n";
    const text = `${head}First paragraph here.\n\nSecond paragraph here.\n`;
    assert.strictEqual(serialize(parse(text)), text, "the Guide is canonical fwmd");
    const file = join(dir, "insert.fw.md");
    writeFileSync(file, text);
    const answers: string[] = [];
    const real = { ...api.fwmdEditor.dialogs };
    const driver = await WebviewDriver.connect();
    try {
      // The first test's live tab is still open and `openLive` takes the first page with lines: close it so this is the one.
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await sleep(1500);
      const live = await openLive(driver, vscode.Uri.file(file));
      const frame = live.frame;
      const before = readdirNames(dir);
      let nextFile = join(dir, "pictures", "hut on hill.png");
      api.fwmdEditor.dialogs.pickFile = async (folder) => {
        answers.push(`starts in ${folder.fsPath}`);
        return vscode.Uri.file(nextFile);
      };
      api.fwmdEditor.dialogs.askAlt = async (initial) => {
        answers.push(`alt starts as ${initial}`);
        return "A hut on a hill";
      };
      await frame
        .locator(".cm-line", { hasText: "First paragraph here." })
        .click({ force: true, timeout: 60_000, position: { x: 400, y: 5 } });
      await driver.page.keyboard.press("End");
      await sleep(500);
      const insert = frame.locator(".cm-fw-toolbar button", { hasText: "Insert picture" });
      await insert.click({ force: true });
      const want = `${head}First paragraph here.![A hut on a hill](<pictures/hut on hill.png>)\n\nSecond paragraph here.\n`;
      const deadline = Date.now() + 20_000;
      while (live.doc.getText() !== want && Date.now() < deadline) await sleep(100);
      assert.strictEqual(live.doc.getText(), want, "exactly the markup, at the caret");
      // `canonicalize` is the writer's own form: a picture with no guid must come back whole, not as an object character.
      const canon = canonicalize(live.doc.getText());
      assert.ok(
        canon.includes("![A hut on a hill](<pictures/hut on hill.png>)"),
        `canonicalize keeps the picture's path and caption; it gives ${JSON.stringify(canon.slice(canon.indexOf("First")))}`,
      );
      assert.ok(!canon.includes("&#xFFFC;"), "no picture is turned into an object character");
      assert.strictEqual(canonicalize(canon), canon, "canonical text is stable");
      assert.deepStrictEqual(answers, [`starts in ${dir}`, "alt starts as hut on hill"]);
      assert.deepStrictEqual(readdirNames(dir), before, "no file was copied or moved");
      // A file outside the workspace is refused with a note, and the text is untouched.
      nextFile = outsideFile;
      await frame
        .locator(".cm-line", { hasText: "Second paragraph here." })
        .click({ force: true, timeout: 60_000, position: { x: 400, y: 5 } });
      await insert.click({ force: true });
      await frame
        .locator(".cm-fw-toolbar-note", { hasText: "outside the workspace" })
        .waitFor({ state: "attached", timeout: 20_000 });
      assert.strictEqual(live.doc.getText(), want, "nothing was written for the refused file");
      await takeScreenshot("live-insert-picture", { theme: "both", settleMs: 1000 });
    } finally {
      Object.assign(api.fwmdEditor.dialogs, real);
      rmSync(outsideFile, { force: true });
      await driver.close();
    }
  });
});
