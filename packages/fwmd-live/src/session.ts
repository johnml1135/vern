// One open live editor, from the host's side, without vscode: the handshake, the push/edit/ack cycle, the
// echo of our own edits, and the resync when the two texts cannot be reconciled. The extension gives it a
// TextDocument port; the tests and the browser harness give it a simulated document.

import { DocAuthority, type DocChange, type LineEdit, normalizeEol } from "./authority.ts";
import type { LiveConfig } from "./config.ts";
import { capDiagnostics } from "./diagnostics-cap.ts";
import type { HostToWeb, Request, Response, WebToHost, WireDiagnostic } from "./protocol.ts";

/** What the session needs of the document it edits. */
export interface DocumentPort {
  getText(): string;
  /** Changes with every change of the document (`TextDocument.version`). */
  version(): number;
  /** How many lines the document has (`TextDocument.lineCount`): the cheap check that the two texts still agree. */
  lineCount(): number;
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
  /** The host refused the edit (a read-only document): called before the page is reset, so its new config can say so. */
  onRejected?(): void;
  /**
   * Someone else changed the document, so it is editable after all: the host forgets an earlier refusal and returns
   * true if its config changed (the page is then told, and types again).
   */
  onExternalChange?(): boolean;
  /** A push was turned away because the document moved, and is made again. */
  onRetry?(): void;
  /** The page reported an uncaught error or a blocked resource. */
  report?(message: string): void;
}

/** How often one push is made again after the document moved under it, before the page is given a fresh start. */
const MAX_RETRIES = 5;

export class SyncSession {
  authority: DocAuthority | undefined;
  ready = false;
  readonly #deps: SessionDeps;
  #chain: Promise<unknown> = Promise.resolve();
  #pending = 0;
  #inflight: LineEdit[] | undefined;
  /**
   * The document version at which the authority's text last equalled the document's. A push for the same version needs
   * no comparison of the whole text (5 MB copied and joined per key, #264): the document's events keep the authority
   * level, and the line counts are checked as they arrive.
   */
  #synced = -1;

  constructor(deps: SessionDeps) {
    this.#deps = deps;
  }

  /** One thing at a time: a push and the document events it causes must not interleave. */
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.#chain.then(fn, fn);
    this.#chain = next.catch(() => undefined);
    return next;
  }

  /**
   * A fresh start for the page. `drop` is set only by the resync a push caused, when the host took or refused that
   * push: the page then does not merge its typing over the new text. Any other reset leaves the typing to be merged.
   */
  init(drop = false): void {
    this.#inflight = undefined;
    const d = this.#deps;
    this.authority = new DocAuthority(d.port.getText(), d.nextSession());
    this.#synced = d.port.version();
    d.post({
      type: "init",
      session: this.authority.session,
      text: this.authority.text,
      config: d.config(),
      drop,
    });
    this.sendDiagnostics();
  }

  resync(drop = false): void {
    this.#deps.onResync?.();
    this.init(drop);
  }

  sendDiagnostics(): void {
    if (this.ready)
      this.#deps.post({ type: "diagnostics", ...capDiagnostics(this.#deps.diagnostics()) });
  }

  /** Asks the page to put its caret at `position` and scroll to it; false when the page is not up yet. */
  reveal(position: { line: number; character: number }): boolean {
    if (!this.ready) return false;
    this.#deps.post({ type: "reveal", position });
    return true;
  }

  sendConfig(): void {
    if (this.ready) this.#deps.post({ type: "config", config: this.#deps.config() });
  }

  /**
   * The webview's changes become one edit of the document. The authority takes them at once, and the document's own
   * event for them (the echo) is recognized and skipped when it comes.
   */
  async push(msg: Extract<WebToHost, { type: "push" }>, attempt = 0): Promise<void> {
    const a = this.authority;
    const d = this.#deps;
    if (!a || msg.session !== a.session) return;
    // The document moved and its events are queued behind this push: let them go first (they bring the authority up
    // to date, so this push is then answered as "behind") instead of editing at stale positions.
    if (this.#pending > 0) {
      void this.run(() => this.push(msg, attempt));
      return;
    }
    if (d.port.version() !== this.#synced) {
      // The document moved without an event of ours: compare the texts once and carry on from there.
      if (normalizeEol(d.port.getText()) !== a.text) {
        this.resync();
        return;
      }
      this.#synced = d.port.version();
    }
    let prepared: ReturnType<DocAuthority["prepare"]>;
    try {
      prepared = a.prepare(msg.version, msg.updates);
    } catch {
      this.resync();
      return;
    }
    if (!prepared) {
      // The client is behind: it gets what it missed and pushes again.
      this.#sendSince(a, msg.version);
      return;
    }
    const at = d.port.version();
    this.#inflight = prepared.edits;
    // A throw from the workbench is a refusal like any other: one reset, never an unhandled rejection.
    const ok = await d.port.applyEdits(prepared.edits).catch(() => false);
    if (!ok) {
      this.#inflight = undefined;
      if (d.port.version() !== at) {
        // Not a refusal: the document moved while the edit was on its way, and the workbench will not edit a text it
        // has not seen. The authority has not taken the keystrokes; the document's events go first (they reach the
        // page as updates it rebases its typing over), then the push is made again.
        d.onRetry?.();
        if (attempt >= MAX_RETRIES) this.resync();
        else void this.run(() => this.push(msg, attempt + 1));
        return;
      }
      d.onRejected?.();
      this.resync(true);
      return;
    }
    prepared.commit();
    this.#sendSince(a, msg.version, true);
  }

  /** `taken`: the answer is to a push the document took, so a fresh start it needs is the push-caused kind. */
  #sendSince(a: DocAuthority, from: number, taken = false): void {
    const updates = a.updatesSince(from);
    if (!updates) {
      this.resync(taken);
      return;
    }
    this.#deps.post({ type: "updates", session: a.session, from, updates });
  }

  /** The document changed (any cause, ours included): the one entry for its change events. */
  onDocumentChange(changes: DocChange[]): void {
    if (changes.length === 0) return;
    this.#pending++;
    void this.run(() => this.#event(changes));
  }

  #event(changes: DocChange[]): void {
    this.#pending--;
    const a = this.authority;
    const d = this.#deps;
    if (!a) return;
    if (this.#inflight && sameEdits(this.#inflight, changes)) {
      // The echo of the edit we made: the authority has it already.
      this.#inflight = undefined;
    } else {
      const before = a.version;
      const update = a.applyExternal(changes);
      if (update) d.post({ type: "updates", session: a.session, from: before, updates: [update] });
      if (d.onExternalChange?.()) this.sendConfig();
    }
    // Only when nothing else is queued is the document's text the state after this event: compare then. A push the
    // workbench turned away for a moved document never reached the authority, so the two still agree.
    if (this.#pending === 0) {
      if (d.port.lineCount() !== a.lines) this.resync();
      else this.#synced = d.port.version();
    }
  }

  #flushes = new Map<number, () => void>();
  #flushCount = 0;

  /**
   * Asks the page to push what it has typed and waits until the document has it, so a save never leaves out the
   * last characters. Gives up after `timeoutMs`, under VS Code's own wait for a save participant (a page that is gone
   * must not hold the save).
   */
  flush(timeoutMs = 1000): Promise<void> {
    if (!this.ready || !this.authority) return Promise.resolve();
    const token = ++this.#flushCount;
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.#flushes.delete(token);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.#flushes.set(token, done);
      this.#deps.post({ type: "flush", token });
    });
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
        case "flushed":
          this.#flushes.get(msg.token)?.();
          return;
        case "error":
          this.#deps.report?.(msg.message);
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

/** Whether a document event is exactly the edits we asked for (same ranges and text, in any order). */
function sameEdits(ours: LineEdit[], event: DocChange[]): boolean {
  if (ours.length !== event.length) return false;
  const key = (e: DocChange) =>
    `${e.start.line}:${e.start.character}-${e.end.line}:${e.end.character}=${normalizeEol(e.text)}`;
  const mine = ours.map(key).sort();
  const theirs = event.map(key).sort();
  return mine.every((k, i) => k === theirs[i]);
}
