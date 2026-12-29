import * as assert from "node:assert";

// Real mouse and keyboard for webviews, such as FieldWorks Markdown's Rich editor (#569): VS Code has no command
// that reads, types or right-clicks in one, so this drives the window over its own debugging port
// (`--remote-debugging-port`, from VERN_INTEGRATION_CDP_PORT). No dependency: Node's WebSocket.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Target {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

class Session {
  #next = 0;
  readonly #waiting = new Map<number, (m: { result?: unknown; error?: unknown }) => void>();
  readonly #socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as { id?: number; result?: unknown; error?: unknown };
      if (m.id !== undefined) this.#waiting.get(m.id)?.(m);
    });
  }

  static open(url: string): Promise<Session> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => resolve(new Session(socket)));
      socket.addEventListener("error", () => reject(new Error(`cannot connect to ${url}`)));
    });
  }

  send<T = unknown>(method: string, params: object = {}): Promise<T> {
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, (m) => {
        this.#waiting.delete(id);
        if (m.error) reject(new Error(`${method}: ${JSON.stringify(m.error)}`));
        else resolve(m.result as T);
      });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const r = await this.send<{ result: { value: T }; exceptionDetails?: unknown }>(
      "Runtime.evaluate",
      { expression, returnByValue: true },
    );
    assert.ok(!r.exceptionDetails, `${expression}: ${JSON.stringify(r.exceptionDetails)}`);
    return r.result.value;
  }

  close(): void {
    this.#socket.close();
  }
}

export interface Point {
  x: number;
  y: number;
}

/** The window and the webview that holds the Rich editor. */
export class RichWindow {
  private readonly page: Session;
  private readonly frame: Session;
  private readonly id: string;

  private constructor(page: Session, frame: Session, id: string) {
    this.page = page;
    this.frame = frame;
    this.id = id;
  }

  static async connect(port: number, holding = ".ProseMirror"): Promise<RichWindow> {
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Target[];
    const pageTarget = targets.find((t) => t.type === "page" && t.url.includes("workbench"));
    assert.ok(pageTarget, `no workbench page in ${JSON.stringify(targets.map((t) => t.url))}`);
    const page = await Session.open(pageTarget.webSocketDebuggerUrl);
    try {
      for (const t of targets.filter((x) => x.url.startsWith("vscode-webview:"))) {
        const frame = await Session.open(t.webSocketDebuggerUrl);
        let rich = false;
        try {
          rich = await frame.evaluate<boolean>(
            // A webview's service worker is a target too, and has no document.
            `typeof document !== 'undefined' && !!document.getElementById('active-frame')?.contentDocument?.querySelector(${JSON.stringify(holding)})`,
          );
        } catch (e) {
          frame.close();
          throw e;
        }
        const id = new URL(t.url).searchParams.get("id");
        if (rich && id) return new RichWindow(page, frame, id);
        frame.close();
      }
      throw new Error("no Rich editor webview");
    } catch (e) {
      page.close();
      throw e;
    }
  }

  /** Where the webview's top left corner is in the window. */
  private async origin(): Promise<Point> {
    const at = await this.page.evaluate<Point | null>(
      `(() => { const f = [...document.querySelectorAll('iframe')].find((i) => i.src.includes(${JSON.stringify(this.id)}));
        if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.x, y: r.y }; })()`,
    );
    assert.ok(at, "the Rich editor's frame is not in the window");
    return at;
  }

  /** The middle of the rectangle `expression` names, evaluated in the editor's document as `d`. */
  private async middle(expression: string): Promise<Point | undefined> {
    const at = await this.frame.evaluate<Point | null>(
      `(() => { const f = document.getElementById('active-frame'); const d = f.contentDocument;
        const r = ${expression}; if (!r) return null; const o = f.getBoundingClientRect();
        return { x: o.x + r.x + r.width / 2, y: o.y + r.y + r.height / 2 }; })()`,
    );
    if (!at) return undefined;
    const origin = await this.origin();
    return { x: origin.x + at.x, y: origin.y + at.y };
  }

  /** The page's height and where the Rich editor's first and last blocks are in it. */
  async viewport(): Promise<unknown> {
    return this.frame.evaluate(
      `(() => { const d = document.getElementById('active-frame').contentDocument;
        const blocks = [...d.querySelector('.ProseMirror').children];
        const at = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; };
        return { width: d.defaultView.innerWidth, height: d.defaultView.innerHeight, blocks: blocks.length,
          first: at(blocks[0]), last: at(blocks.at(-1)) }; })()`,
    );
  }

  /** Scrolls the webview so its first element matching `selector` is in view. */
  async reveal(selector: string): Promise<void> {
    await this.frame.evaluate(
      `document.getElementById('active-frame').contentDocument.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'end' })`,
    );
  }

  /** The first place `word` is drawn. */
  async word(word: string): Promise<Point> {
    const at = await this.middle(
      `(() => { const w = d.createTreeWalker(d.querySelector('.ProseMirror'), 4);
        for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.data.indexOf(${JSON.stringify(word)});
          if (i >= 0) { const g = d.createRange(); g.setStart(n, i); g.setEnd(n, i + ${word.length});
            return g.getBoundingClientRect(); } }
        return null; })()`,
    );
    assert.ok(at, `${word} is not drawn in the Rich editor`);
    return at;
  }

  /** The middle of the first element of the editor matching `selector`. */
  async element(selector: string): Promise<Point> {
    const at = await this.middle(
      `[...d.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length > 0)?.getBoundingClientRect()`,
    );
    assert.ok(at, `no ${selector} is drawn in the Rich editor`);
    return at;
  }

  /** The class and text of what is on top at a point of the window that lies in the editor: what a click there hits. */
  async topAt(at: Point): Promise<string> {
    const o = await this.origin();
    return this.frame.evaluate<string>(
      `(() => { const f = document.getElementById('active-frame'); const r = f.getBoundingClientRect();
        const e = f.contentDocument.elementFromPoint(${at.x - o.x} - r.x, ${at.y - o.y} - r.y);
        return e ? e.className + ' | ' + e.textContent.trim().slice(0, 80) : 'nothing'; })()`,
    );
  }

  /** The nearest `data-vscode-context` attribute around the element at a point of the window inside the editor (#594). Never throws. */
  async contextAt(at: Point): Promise<string | null> {
    let o: Point;
    try {
      o = await this.origin();
    } catch (e) {
      return `origin unavailable: ${e instanceof Error ? e.message : String(e)}`;
    }
    try {
      return await this.frame.evaluate<string | null>(
        `(() => { const f = document.getElementById('active-frame'); const d = f?.contentDocument;
          if (!f || !d) return 'frame or contentDocument unavailable';
          const r = f.getBoundingClientRect();
          const e = d.elementFromPoint(${at.x - o.x} - r.x, ${at.y - o.y} - r.y);
          return e?.closest?.('[data-vscode-context]')?.getAttribute('data-vscode-context') ?? null; })()`,
      );
    } catch (e) {
      return `contextAt failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  /** Observed DOM state of VS Code's context menu inside `.context-view` for timeout diagnostics (#594). */
  async contextMenuState(): Promise<{
    contextViews: number;
    menus: number;
    menuHtml: string[];
    items: string[];
    activeElement: string;
  }> {
    return this.page.evaluate(
      `(() => {
        const views = [...document.querySelectorAll('.context-view')];
        const menus = [...document.querySelectorAll('.context-view .monaco-menu')];
        const items = [...document.querySelectorAll('.context-view .action-label')]
          .map((e) => e.textContent?.trim() ?? '')
          .filter((s) => s.length > 0);
        const ae = document.activeElement;
        const cls = ae && typeof ae.className === 'string' ? ae.className.trim() : '';
        const activeElement = ae
          ? ae.tagName + (cls ? '.' + cls.replace(/\\s+/g, '.') : '')
          : 'none';
        return {
          contextViews: views.length,
          menus: menus.length,
          menuHtml: menus.map((m) => m.innerHTML.slice(0, 500)),
          items,
          activeElement,
        };
      })()`,
    );
  }

  /** Whether an element of the editor matching `selector` is drawn. */
  async shown(selector: string): Promise<boolean> {
    return this.frame.evaluate<boolean>(
      `[...document.getElementById('active-frame').contentDocument.querySelectorAll(${JSON.stringify(selector)})].some((e) => e.getClientRects().length > 0)`,
    );
  }

  /** Measures rendered widths for elements matching `selector` inside the webview document. */
  async measure(selector: string): Promise<
    {
      text: string;
      title: string;
      width: number;
      right: number;
      scrollWidth: number;
      clientWidth: number;
      rowWidth: number;
      rowRight: number;
      hasDescription: boolean;
    }[]
  > {
    return this.frame.evaluate(
      `(() => { const d = document.getElementById('active-frame').contentDocument;
        return [...d.querySelectorAll(${JSON.stringify(selector)})].map((e) => {
          const rect = e.getBoundingClientRect();
          const row = e.closest('.vern-tree-row');
          const rowRect = row?.getBoundingClientRect();
          return {
            text: e.textContent?.trim() ?? '',
            title: row?.getAttribute('title') ?? '',
            width: Math.round(rect.width),
            right: Math.round(rect.right),
            scrollWidth: e.scrollWidth,
            clientWidth: e.clientWidth,
            rowWidth: rowRect ? Math.round(rowRect.width) : 0,
            rowRight: rowRect ? Math.round(rowRect.right) : 0,
            hasDescription: !!row?.querySelector('.vern-tree-description'),
          };
        }); })()`,
    );
  }

  /** The text of FieldWorks Markdown's notifications on screen. */
  async warnings(): Promise<string[]> {
    const all = await this.labels("window", ".notification-list-item-message");
    return all.filter((text) => text.startsWith("FWMD:"));
  }

  async click(at: Point, button: "left" | "right" = "left"): Promise<void> {
    await this.move(at);
    for (const type of ["mousePressed", "mouseReleased"])
      await this.page.send("Input.dispatchMouseEvent", { type, ...at, button, clickCount: 1 });
  }

  async move(at: Point): Promise<void> {
    await this.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  }

  /** From now on, notes whether the editor's document gets the pointer and an answer to a hover (vern#774). */
  async watchPointer(): Promise<void> {
    await this.frame.evaluate(
      `(() => { const w = document.getElementById('active-frame').contentWindow;
        if (!w.vernPointer) {
          for (const type of ['mousemove', 'mousedown'])
            w.addEventListener(type, () => { w.vernPointer[type] = true; }, true);
          w.addEventListener('message', (e) => { if (e.data?.type === 'hoverReply') w.vernPointer.hoverReply = e.data.hover ? 'yes' : 'empty'; });
        }
        w.vernPointer = { mousemove: false, mousedown: false, hoverReply: 'no' }; })()`,
    );
  }

  /** What has arrived since `watchPointer`, as words for a log; no document text. */
  async pointerSeen(): Promise<string> {
    return this.frame.evaluate<string>(
      `(() => { const p = document.getElementById('active-frame').contentWindow.vernPointer;
        return p ? 'mousemove=' + (p.mousemove ? 'yes' : 'no') + ' mousedown=' + (p.mousedown ? 'yes' : 'no') + ' hoverReply=' + p.hoverReply
          : 'unknown (the editor was drawn anew)'; })()`,
    );
  }

  async key(key: string, code: number, modifiers = 0): Promise<void> {
    const event = { key, windowsVirtualKeyCode: code, modifiers };
    await this.page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
    await this.page.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  }

  /** Types as a keyboard does, one character at a time. */
  async type(text: string): Promise<void> {
    for (const c of text) {
      await this.page.send("Input.insertText", { text: c });
      await sleep(30);
    }
  }

  /** The labels of the elements matching `selector`, in the window (VS Code's menus) or the editor. */
  async labels(where: "window" | "editor", selector: string): Promise<string[]> {
    const all = `[...d.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent.trim())`;
    return where === "window"
      ? this.page.evaluate<string[]>(`(() => { const d = document; return ${all}; })()`)
      : this.frame.evaluate<string[]>(
          `(() => { const d = document.getElementById('active-frame').contentDocument; return ${all}; })()`,
        );
  }

  /** The element of the editor or the window whose text is `label`, to click. */
  async find(where: "window" | "editor", selector: string, label: string): Promise<Point> {
    const pick = `[...d.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.trim() === ${JSON.stringify(label)})?.getBoundingClientRect()`;
    const at =
      where === "editor"
        ? await this.middle(pick)
        : await this.page.evaluate<Point | null>(
            `(() => { const d = document; const r = ${pick}; return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
          );
    assert.ok(at, `no ${label} in ${JSON.stringify(await this.labels(where, selector))}`);
    return at;
  }

  close(): void {
    this.page.close();
    this.frame.close();
  }
}

/** The workbench page alone: what has no VS Code command, such as reading a notification and pressing its button. */
export class Workbench {
  private readonly page: Session;

  private constructor(page: Session) {
    this.page = page;
  }

  static async connect(port: number): Promise<Workbench> {
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Target[];
    const target = targets.find((t) => t.type === "page" && t.url.includes("workbench"));
    assert.ok(target, `no workbench page in ${JSON.stringify(targets.map((t) => t.url))}`);
    return new Workbench(await Session.open(target.webSocketDebuggerUrl));
  }

  /** The text of the elements matching `selector`. */
  async texts(selector: string): Promise<string[]> {
    return this.page.evaluate<string[]>(
      `[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent.trim())`,
    );
  }

  /** Whether an element matching `selector` is currently visible on screen. */
  async visible(selector: string): Promise<boolean> {
    return this.page.evaluate<boolean>(
      `[...document.querySelectorAll(${JSON.stringify(selector)})].some((e) => { const s = getComputedStyle(e); return s.display !== 'none' && s.visibility !== 'hidden' && e.getClientRects().length > 0; })`,
    );
  }

  /** Clicks the element matching `selector` whose text is `label`. */
  async click(selector: string, label: string): Promise<void> {
    const at = await this.page.evaluate<Point | null>(
      `(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.trim() === ${JSON.stringify(label)});
        if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    assert.ok(at, `no ${label} in ${JSON.stringify(await this.texts(selector))}`);
    await this.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    for (const type of ["mousePressed", "mouseReleased"])
      await this.page.send("Input.dispatchMouseEvent", {
        type,
        ...at,
        button: "left",
        clickCount: 1,
      });
  }

  /** Rests the pointer on the first element matching `selector` whose text holds `part`, so its hover opens. */
  async hover(selector: string, part: string): Promise<void> {
    const at = await this.page.evaluate<Point | null>(
      `(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(part)}));
        if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    assert.ok(at, `no ${part} in ${JSON.stringify(await this.texts(selector))}`);
    await this.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
    await this.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  }

  /** Moves the pointer away, so a hover closes. */
  async leave(): Promise<void> {
    await this.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 400, y: 200 });
  }

  close(): void {
    this.page.close();
  }
}
