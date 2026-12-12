// Drives a custom editor's real webview from the extension-host tests, over the Chrome DevTools Protocol that
// `.vscode-test.mjs` opens on VERN_CDP_PORT. The extension host cannot reach a webview's DOM; a person's keystrokes
// reach it through the workbench, so the test sends real key events to the workbench page and reads the page back.
import { type Browser, chromium, type Frame, type Page } from "playwright-core";
import * as vscode from "vscode";
import { LIVE_GUIDE_VIEW_TYPE } from "../../src/shown-documents.ts";

export class WebviewDriver {
  readonly browser: Browser;
  readonly page: Page;

  private constructor(browser: Browser, page: Page) {
    this.browser = browser;
    this.page = page;
  }

  static async connect(): Promise<WebviewDriver> {
    const port = process.env.VERN_CDP_PORT;
    if (!port) throw new Error("VERN_CDP_PORT is not set: run the suite through .vscode-test.mjs");
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const pages = browser.contexts().flatMap((c) => c.pages());
    const page = pages.find((p) => p.url().includes("workbench")) ?? pages[0];
    if (!page) throw new Error("no workbench page on the DevTools port");
    return new WebviewDriver(browser, page);
  }

  /** The frame (any depth) holding `selector`, waiting until there is one. */
  async frameWith(selector: string, timeoutMs = 20_000): Promise<Frame> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const f of this.page.frames()) {
        try {
          if ((await f.locator(selector).count()) > 0) return f;
        } catch {
          // a frame that navigated or detached while being asked
        }
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`no frame with ${selector} after ${timeoutMs} ms`);
  }

  async close(): Promise<void> {
    // connectOverCDP: closing the browser object only drops this connection, it does not quit VS Code.
    await this.browser.close();
  }
}

/** A live editor open on a document, as a person sees it. */
export interface OpenLive {
  doc: vscode.TextDocument;
  frame: Frame;
  /** Milliseconds from asking VS Code to open it to the first line drawn. */
  openMs: number;
  focusEditor(): Promise<void>;
  /** What the page shows, as text (markup hidden off the caret line is not in it). */
  contentText(): Promise<string>;
  /** A picture of the editor area. */
  shot(path: string): Promise<void>;
}

export async function openLive(driver: WebviewDriver, uri: vscode.Uri): Promise<OpenLive> {
  const t0 = performance.now();
  await vscode.commands.executeCommand("vscode.openWith", uri, LIVE_GUIDE_VIEW_TYPE);
  const frame = await driver.frameWith(".cm-content .cm-line");
  const openMs = performance.now() - t0;
  const doc = await vscode.workspace.openTextDocument(uri);
  return {
    doc,
    frame,
    openMs,
    focusEditor: async () => {
      await frame.locator(".cm-content").click({ position: { x: 5, y: 5 } });
    },
    contentText: () => frame.locator(".cm-content").innerText(),
    shot: async (path) => {
      // Toasts (a download offer, a status note) are not what the picture is about.
      await vscode.commands.executeCommand("notifications.clearAll");
      await new Promise((r) => setTimeout(r, 300));
      // The editor's webview is the biggest one on screen (the sidebar's views are webviews too).
      const boxes = await driver.page.locator("iframe.webview").evaluateAll((els) =>
        els.map((e) => {
          const r = e.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        }),
      );
      const box = boxes.sort((a, b) => b.width * b.height - a.width * a.height)[0];
      await driver.page.screenshot({ path, ...(box ? { clip: box } : {}) });
    },
  };
}
