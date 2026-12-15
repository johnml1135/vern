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

/** How many updates the log keeps: a client further behind than this gets a fresh start instead of the history. */
export const MAX_LOG = 2000;

export const normalizeEol = (s: string): string => s.replace(/\r\n?/g, "\n");

export class DocAuthority {
  readonly session: number;
  #doc: Text;
  #log: WireUpdate[] = [];
  /** How many updates were trimmed from the front of the log. */
  #base = 0;

  constructor(text: string, session: number) {
    this.session = session;
    this.#doc = Text.of(normalizeEol(text).split("\n"));
  }

  /** How many updates the session has had; a client at this version has seen everything. */
  get version(): number {
    return this.#base + this.#log.length;
  }

  /** How many lines the text has. */
  get lines(): number {
    return this.#doc.lines;
  }

  /** The text of a zero-based line (without its line end); empty outside the document. */
  lineText(line: number): string {
    return line >= 0 && line < this.#doc.lines ? this.#doc.line(line + 1).text : "";
  }

  get text(): string {
    return this.#doc.toString();
  }

  /** The updates a client at `version` missed, or undefined when the log no longer reaches back that far. */
  updatesSince(version: number): WireUpdate[] | undefined {
    if (version < this.#base) return undefined;
    return this.#log.slice(version - this.#base);
  }

  #append(u: WireUpdate): void {
    this.#log.push(u);
    if (this.#log.length > MAX_LOG * 2) {
      const drop = this.#log.length - MAX_LOG;
      this.#log = this.#log.slice(drop);
      this.#base += drop;
    }
  }

  #offset(p: WirePosition): number {
    const lineNo = Math.min(Math.max(p.line, 0), this.#doc.lines - 1) + 1;
    const line = this.#doc.line(lineNo);
    return line.from + Math.min(Math.max(p.character, 0), line.length);
  }

  /**
   * The webview's updates, accepted only when it has seen the whole log. Returns the edits to make to the
   * TextDocument (in the coordinates of the text before this call) and a `commit` that makes the authority take the
   * updates once the document has taken the edits; or undefined when the client is behind. Nothing changes until
   * `commit`, so an edit the workbench turns away (the document moved first) leaves the authority as it was.
   */
  prepare(
    version: number,
    updates: WireUpdate[],
  ): { edits: LineEdit[]; commit(): void } | undefined {
    if (version !== this.version || updates.length === 0) return undefined;
    const sets = updates.map((u) => ChangeSet.fromJSON(u.changes));
    let length = this.#doc.length;
    for (const s of sets) {
      if (s.length !== length) throw new Error("update is not against the current document");
      length = s.newLength;
    }
    const composed = sets.reduce((a, b) => a.compose(b));
    const edits = this.#editsOf(composed);
    return {
      edits,
      commit: () => {
        if (version !== this.version) throw new Error("the authority moved before the commit");
        for (const [i, u] of updates.entries()) {
          this.#append(u);
          this.#doc = (sets[i] as ChangeSet).apply(this.#doc);
        }
      },
    };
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
   * A change someone else made to the TextDocument (the text editor beside, undo, a formatter, git), as VS Code
   * reports it: ranges of the text before the event. Returns the update to send to the webview.
   */
  applyExternal(changes: DocChange[]): WireUpdate | undefined {
    if (changes.length === 0) return undefined;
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
    const update: WireUpdate = { clientID: "vscode", changes: set.toJSON() };
    this.#append(update);
    this.#doc = set.apply(this.#doc);
    return update;
  }
}
