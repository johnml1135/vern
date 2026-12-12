// One open live editor, from the host's side, without vscode: the handshake, the push/edit/ack cycle, the
// echo of our own edits, and the resync when the two texts cannot be reconciled. The extension gives it a
// TextDocument port; the tests and the browser harness give it a simulated document.
import { DocAuthority, type DocChange, type LineEdit, normalizeEol } from "./authority.ts";
import type { LiveConfig } from "./config.ts";
import type { HostToWeb, Request, Response, WebToHost, WireDiagnostic } from "./protocol.ts";

/** What the session needs of the document it edits. */
export interface DocumentPort {
  getText(): string;
  /** Applies the edits (all in the coordinates of the text before) as one undoable change. */
  applyEdits(edits: LineEdit[]): Promise<boolean>;
}

export interface SessionDeps {
  port: DocumentPort;
  post(msg: HostToWeb): void;
  config(): LiveConfig;
  diagnostics(): WireDiagnostic[];
  answer(request: Request): Promise<Response>;
  /** A fresh, never-reused session number. */
  nextSession(): number;
  onResync?(): void;
}

export class SyncSession {
  authority: DocAuthority | undefined;
  ready = false;
  readonly #deps: SessionDeps;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(deps: SessionDeps) {
    this.#deps = deps;
  }

  /** One thing at a time: a push and the document events it causes must not interleave. */
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.#chain.then(fn, fn);
    this.#chain = next.catch(() => undefined);
    return next;
  }

  init(): void {
    const d = this.#deps;
    this.authority = new DocAuthority(d.port.getText(), d.nextSession());
    d.post({
      type: "init",
      session: this.authority.session,
      text: this.authority.text,
      config: d.config(),
    });
    this.sendDiagnostics();
  }

  resync(): void {
    this.#deps.onResync?.();
    this.init();
  }

  sendDiagnostics(): void {
    if (this.ready) this.#deps.post({ type: "diagnostics", items: this.#deps.diagnostics() });
  }

  sendConfig(): void {
    if (this.ready) this.#deps.post({ type: "config", config: this.#deps.config() });
  }

  /** The webview's changes become one edit of the document. */
  async push(msg: Extract<WebToHost, { type: "push" }>): Promise<void> {
    const a = this.authority;
    const d = this.#deps;
    if (!a || msg.session !== a.session) return;
    // The document already moved: its change event is queued behind this push. Let that go first (it brings the
    // authority up to date, so this push is then answered as "behind") instead of editing at stale positions.
    if (normalizeEol(d.port.getText()) !== a.text) {
      void this.run(() => this.push(msg));
      return;
    }
    let edits: LineEdit[] | undefined;
    try {
      edits = a.push(msg.version, msg.updates);
    } catch {
      this.resync();
      return;
    }
    if (!edits) {
      // The client is behind: it gets what it missed and pushes again.
      d.post({
        type: "updates",
        session: a.session,
        from: msg.version,
        updates: a.updatesSince(msg.version),
      });
      return;
    }
    const ok = await d.port.applyEdits(edits);
    // An edit made elsewhere between our reading and applying shifts the ranges: never trust, compare.
    if (!ok || normalizeEol(d.port.getText()) !== a.text) {
      this.resync();
      return;
    }
    d.post({
      type: "updates",
      session: a.session,
      from: msg.version,
      updates: a.updatesSince(msg.version),
    });
  }

  /** The document changed and the webview did not do it (the text editor beside, undo, a formatter, git). */
  external(changes: DocChange[]): void {
    const a = this.authority;
    const d = this.#deps;
    if (!a || changes.length === 0) return;
    const before = a.version;
    const update = a.external(changes, d.port.getText());
    if (update) d.post({ type: "updates", session: a.session, from: before, updates: [update] });
    else if (normalizeEol(d.port.getText()) !== a.text) this.resync();
  }

  handle(msg: WebToHost): Promise<void> {
    return this.run(async () => {
      switch (msg.type) {
        case "ready":
          this.ready = true;
          this.init();
          return;
        case "push":
          await this.push(msg);
          return;
        case "request": {
          try {
            const result = await this.#deps.answer(msg.request);
            this.#deps.post({ type: "response", id: msg.id, ok: true, result });
          } catch (e) {
            this.#deps.post({
              type: "response",
              id: msg.id,
              ok: false,
              error: e instanceof Error ? e.message : String(e),
            });
          }
        }
      }
    });
  }
}
