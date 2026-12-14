// A simulated extension host for tests and the browser harness: a TextDocument as a string, the same
// SyncSession the extension uses, and "someone else" edits (the text editor beside) as `externalEdit`.
import type { DocChange, LineEdit } from "./authority.ts";
import { DEFAULT_CONFIG, type LiveConfig } from "./config.ts";
import type {
  HostToWeb,
  Request,
  Response,
  WebToHost,
  WireDiagnostic,
  WirePosition,
} from "./protocol.ts";
import { SyncSession } from "./session.ts";

export interface SimOptions {
  config?: LiveConfig;
  /** Milliseconds `applyEdits` takes (the round trip to the workbench). */
  applyDelayMs?: number;
  answer?: (r: Request) => Promise<Response>;
  /** The document refuses every edit, as a read-only file does. */
  readOnly?: boolean;
}

export class SimHost {
  text: string;
  resyncs = 0;
  edits = 0;
  /** How many edits were refused; once one is, the config says `readOnly`. */
  refused = 0;
  diagnostics: WireDiagnostic[] = [];
  applyDelayMs: number;
  /** Set by whoever owns the webview: where `post` goes. */
  toWeb: (msg: HostToWeb) => void = () => undefined;
  /** The document refuses every edit while this is set. */
  readOnly: boolean;
  readonly session: SyncSession;
  readonly posted: HostToWeb[] = [];
  #sessions = 0;

  constructor(text: string, opts: SimOptions = {}) {
    this.text = text;
    this.readOnly = opts.readOnly ?? false;
    this.applyDelayMs = opts.applyDelayMs ?? 0;
    this.session = new SyncSession({
      port: {
        getText: () => this.text,
        applyEdits: async (edits) => {
          if (this.applyDelayMs > 0) await new Promise((r) => setTimeout(r, this.applyDelayMs));
          else await Promise.resolve();
          if (this.readOnly) return false;
          this.#apply(edits);
          return true;
        },
      },
      post: (m) => {
        this.posted.push(m);
        this.toWeb(m);
      },
      config: () => ({ ...(opts.config ?? DEFAULT_CONFIG), readOnly: this.refused > 0 }),
      diagnostics: () => this.diagnostics,
      answer: opts.answer ?? (async () => ({ method: "hover", html: [] })),
      nextSession: () => ++this.#sessions,
      onResync: () => {
        this.resyncs++;
      },
      onExternalChange: () => {
        const was = this.refused > 0;
        this.refused = 0;
        return was;
      },
      onRejected: () => {
        this.refused++;
      },
    });
  }

  /** The webview's message arrives. */
  receive(msg: WebToHost): Promise<void> {
    return this.session.handle(msg);
  }

  #offset(p: WirePosition): number {
    const lines = this.text.split("\n");
    const line = Math.min(Math.max(p.line, 0), lines.length - 1);
    let off = 0;
    for (let i = 0; i < line; i++) off += (lines[i]?.length ?? 0) + 1;
    return off + Math.min(p.character, lines[line]?.length ?? 0);
  }

  #apply(edits: LineEdit[]): DocChange[] {
    const resolved = edits
      .map((e) => ({ from: this.#offset(e.start), to: this.#offset(e.end), text: e.text, e }))
      .sort((a, b) => b.from - a.from);
    for (const r of resolved)
      this.text = this.text.slice(0, r.from) + r.text + this.text.slice(r.to);
    this.edits++;
    const changes: DocChange[] = resolved.map((r) => ({
      start: r.e.start,
      end: r.e.end,
      text: r.text,
    }));
    // The event VS Code fires for every change, ours included.
    this.session.onDocumentChange(changes);
    return changes;
  }

  /** Someone other than the webview edits the document, as the text editor beside it would. */
  externalEdit(edits: LineEdit[]): void {
    this.#apply(edits);
  }
}
