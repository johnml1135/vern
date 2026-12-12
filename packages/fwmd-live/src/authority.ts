// The host's side of the document sync: the one authority that CodeMirror's collab protocol needs.
// Pure (no vscode): the extension feeds it the TextDocument's changes and the webview's pushes, and tests drive it
// with both at once. The authority's text is the text both sides agree on, with `\n` line ends.
import { ChangeSet, Text } from "@codemirror/state";
import type { WirePosition, WireUpdate } from "./protocol.ts";

/** A VS Code TextEdit by line and character. */
export interface LineEdit {
  start: WirePosition;
  end: WirePosition;
  text: string;
}

/** A change VS Code reports: a range of the text before the event, and what replaced it. */
export interface DocChange {
  start: WirePosition;
  end: WirePosition;
  text: string;
}

export const normalizeEol = (s: string): string => s.replace(/\r\n?/g, "\n");

export class DocAuthority {
  readonly session: number;
  #doc: Text;
  readonly #log: WireUpdate[] = [];

  constructor(text: string, session: number) {
    this.session = session;
    this.#doc = Text.of(normalizeEol(text).split("\n"));
  }

  /** How many updates the log holds; a client at this version has seen everything. */
  get version(): number {
    return this.#log.length;
  }

  get text(): string {
    return this.#doc.toString();
  }

  updatesSince(version: number): WireUpdate[] {
    return this.#log.slice(version);
  }

  #offset(p: WirePosition): number {
    const lineNo = Math.min(Math.max(p.line, 0), this.#doc.lines - 1) + 1;
    const line = this.#doc.line(lineNo);
    return line.from + Math.min(Math.max(p.character, 0), line.length);
  }

  /**
   * The webview's updates, accepted only when it has seen the whole log. Returns the edits to make to the
   * TextDocument (in the coordinates of the text before this call), or undefined when the client is behind.
   */
  push(version: number, updates: WireUpdate[]): LineEdit[] | undefined {
    if (version !== this.#log.length || updates.length === 0) return undefined;
    const sets = updates.map((u) => ChangeSet.fromJSON(u.changes));
    let length = this.#doc.length;
    for (const s of sets) {
      if (s.length !== length) throw new Error("update is not against the current document");
      length = s.newLength;
    }
    const composed = sets.reduce((a, b) => a.compose(b));
    const edits = this.#editsOf(composed);
    for (const [i, u] of updates.entries()) {
      this.#log.push(u);
      this.#doc = (sets[i] as ChangeSet).apply(this.#doc);
    }
    return edits;
  }

  #editsOf(changes: ChangeSet): LineEdit[] {
    const doc = this.#doc;
    const at = (pos: number): WirePosition => {
      const line = doc.lineAt(pos);
      return { line: line.number - 1, character: pos - line.from };
    };
    const edits: LineEdit[] = [];
    changes.iterChanges((fromA, toA, _fromB, _toB, inserted) =>
      edits.push({ start: at(fromA), end: at(toA), text: inserted.toString() }),
    );
    return edits;
  }

  /**
   * A change someone else made to the TextDocument (the text editor beside, undo, a formatter, git). Returns the
   * update to send, or undefined when the document already equals this text (the echo of our own edit).
   */
  external(changes: DocChange[], documentText: string): WireUpdate | undefined {
    const target = normalizeEol(documentText);
    if (target === this.text) return undefined;
    const specs = changes.map((c) => ({
      from: this.#offset(c.start),
      to: this.#offset(c.end),
      insert: normalizeEol(c.text),
    }));
    let set: ChangeSet;
    try {
      set = ChangeSet.of(specs, this.#doc.length);
    } catch {
      return undefined;
    }
    // Ranges of an event are exact only if this text is the text before it; anything else is a race: say so.
    if (set.apply(this.#doc).toString() !== target) return undefined;
    const update: WireUpdate = { clientID: "vscode", changes: set.toJSON() };
    this.#log.push(update);
    this.#doc = set.apply(this.#doc);
    return update;
  }
}
