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

/** A TextDocument as a string that any number of hosts (open live editors) edit and hear about. */
export class SimDocument {
  text: string;
  /** How many changes the document has had. */
  edits = 0;
  /** Counts every change of the text, as `TextDocument.version` does. */
  version = 0;
  readonly hosts = new Set<SimHost>();

  constructor(text: string) {
    this.text = text;
  }

  #offset(p: WirePosition): number {
    const lines = this.text.split("\n");
    const line = Math.min(Math.max(p.line, 0), lines.length - 1);
    let off = 0;
    for (let i = 0; i < line; i++) off += (lines[i]?.length ?? 0) + 1;
    return off + Math.min(p.character, lines[line]?.length ?? 0);
  }

  apply(edits: LineEdit[]): void {
    const resolved = edits
      .map((e) => ({ from: this.#offset(e.start), to: this.#offset(e.end), text: e.text, e }))
      .sort((a, b) => b.from - a.from);
    for (const r of resolved)
      this.text = this.text.slice(0, r.from) + r.text + this.text.slice(r.to);
    this.edits++;
    this.version++;
    const changes: DocChange[] = resolved.map((r) => ({
      start: r.e.start,
      end: r.e.end,
      text: r.text,
    }));
    // The event VS Code fires for every change, to every editor of the document.
    for (const h of this.hosts) h.session.onDocumentChange(changes);
  }
}

export class SimHost {
  readonly document: SimDocument;
  resyncs = 0;
  /** How many edits were refused; once one is, the config says `readOnly`. */
  refused = 0;
  diagnostics: WireDiagnostic[] = [];
  /** The host's first read of a large Guide is still running. */
  checking = false;
  applyDelayMs: number;
  /** Set by whoever owns the webview: where `post` goes. */
  toWeb: (msg: HostToWeb) => void = () => undefined;
  /** The document refuses every edit while this is set. */
  readOnly: boolean;
  readonly session: SyncSession;
  readonly posted: HostToWeb[] = [];
  #sessions = 0;

  get text(): string {
    return this.document.text;
  }
  get version(): number {
    return this.document.version;
  }
  /** How many changes the shared document has had. */
  /** How many times the session copied the document's whole text. */
  textReads = 0;

  get edits(): number {
    return this.document.edits;
  }

  constructor(text: string | SimDocument, opts: SimOptions = {}) {
    this.document = typeof text === "string" ? new SimDocument(text) : text;
    this.document.hosts.add(this);
    this.readOnly = opts.readOnly ?? false;
    this.applyDelayMs = opts.applyDelayMs ?? 0;
    this.session = new SyncSession({
      port: {
        getText: () => {
          this.textReads++;
          return this.text;
        },
        version: () => this.version,
        lineCount: () => this.text.split("\n").length,
        lineText: (line) => this.text.split("\n")[line] ?? "",
        applyEdits: async (edits) => {
          // The extension host stamps the edit with the version it knows; the workbench turns it away if the text moved.
          const stamped = this.version;
          if (this.applyDelayMs > 0) await new Promise((r) => setTimeout(r, this.applyDelayMs));
          else await Promise.resolve();
          if (this.readOnly || this.version !== stamped) return false;
          this.document.apply(edits);
          return true;
        },
      },
      post: (m) => {
        this.posted.push(m);
        this.toWeb(m);
      },
      config: () => ({ ...(opts.config ?? DEFAULT_CONFIG), readOnly: this.refused > 0 }),
      diagnostics: () => this.diagnostics,
      checking: () => this.checking,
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

  /** Someone other than the webview edits the document, as the text editor beside it would. */
  externalEdit(edits: LineEdit[]): void {
    this.document.apply(edits);
  }
}
