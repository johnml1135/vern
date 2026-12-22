import { beforeEach, describe, expect, it, vi } from "vitest";
import { Editors } from "./features/editors.ts";
import type { ShownDocuments } from "./features/shown-documents.ts";
import { OpenDocuments } from "./open-documents.ts";
import { connectOpenDocuments, textSourceOf } from "./open-documents-adapter.ts";

// A minimal vscode: event emitters, Position/Range, and the editor state the adapter reads.
const world = vi.hoisted(() => {
  type Fn = (e: never) => void;
  const emitter = () => {
    const fns = new Set<Fn>();
    return {
      on: (fn: Fn) => {
        fns.add(fn);
        return { dispose: () => void fns.delete(fn) };
      },
      fire: (e: unknown) => {
        for (const f of [...fns]) f(e as never);
      },
    };
  };
  return {
    emitter,
    open: emitter(),
    close: emitter(),
    change: emitter(),
    active: emitter(),
    visibleRanges: emitter(),
    documents: [] as unknown[],
    activeEditor: undefined as unknown,
  };
});

vi.mock("vscode", () => {
  class Position {
    readonly line: number;
    readonly character: number;
    constructor(line: number, character: number) {
      this.line = line;
      this.character = character;
    }
  }
  class Range {
    readonly start: Position;
    readonly end: Position;
    constructor(start: Position, end: Position) {
      this.start = start;
      this.end = end;
    }
  }
  return {
    Position,
    Range,
    EventEmitter: class {
      #e = world.emitter();
      event = this.#e.on;
      fire = this.#e.fire;
      dispose() {}
    },
    workspace: {
      get textDocuments() {
        return world.documents;
      },
      onDidOpenTextDocument: world.open.on,
      onDidCloseTextDocument: world.close.on,
      onDidChangeTextDocument: world.change.on,
    },
    window: {
      get activeTextEditor() {
        return world.activeEditor;
      },
      onDidChangeActiveTextEditor: world.active.on,
      onDidChangeTextEditorVisibleRanges: world.visibleRanges.on,
    },
    Disposable: {
      from: (...ds: { dispose(): void }[]) => ({
        dispose: () => ds.forEach((d) => void d.dispose()),
      }),
    },
  };
});

class FakeTextDocument {
  version = 1;
  isClosed = false;
  languageId = "fwmd";
  readonly uri: { toString(): string };
  readonly path: string;
  text: string;
  getTextCalls: unknown[][] = [];

  constructor(path: string, text: string) {
    this.path = path;
    this.text = text;
    this.uri = { toString: () => path };
  }

  private lineStarts(): number[] {
    const starts = [0];
    for (let i = 0; i < this.text.length; i++) {
      const c = this.text.charCodeAt(i);
      if (c === 13 && this.text.charCodeAt(i + 1) === 10) i++;
      if (c === 13 || c === 10) starts.push(i + 1);
    }
    return starts;
  }

  get lineCount() {
    return this.lineStarts().length;
  }

  lineAt(line: number) {
    const starts = this.lineStarts();
    const start = starts[line] ?? this.text.length;
    const next = line + 1 < starts.length ? (starts[line + 1] as number) : this.text.length;
    let end = next;
    if (end > start && this.text.charCodeAt(end - 1) === 10) end--;
    if (end > start && this.text.charCodeAt(end - 1) === 13) end--;
    return {
      range: {
        start: { line, character: 0 },
        end: { line, character: end - start },
      },
    };
  }

  getText(range?: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  }) {
    this.getTextCalls.push(range === undefined ? [] : [range]);
    if (!range) return this.text;
    return this.text.slice(this.offsetAt(range.start), this.offsetAt(range.end));
  }

  offsetAt(p: { line: number; character: number }) {
    const starts = this.lineStarts();
    const base = starts[Math.min(Math.max(0, p.line), starts.length - 1)] ?? 0;
    return Math.min(this.text.length, base + p.character);
  }

  positionAt(offset: number) {
    const clamped = Math.max(0, Math.min(offset, this.text.length));
    const starts = this.lineStarts();
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] as number) <= clamped) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, character: clamped - (starts[lo] as number) };
  }
}

const pos = (line: number, character = 0) => ({ line, character });

function fakeShown(isShown: boolean, editors: unknown[]) {
  const shown = { change: new Set<() => void>(), editors: new Set<() => void>() };
  const api = {
    isShown: () => isShown,
    textEditors: () => editors,
    views: () => editors,
    editors: new Editors(),
    onDidChangeShown: (fn: () => void) => {
      shown.change.add(fn);
      return { dispose: () => void shown.change.delete(fn) };
    },
    onDidChangeEditors: (fn: () => void) => {
      shown.editors.add(fn);
      return { dispose: () => void shown.editors.delete(fn) };
    },
  };
  return { api: api as unknown as ShownDocuments, shown, set: (s: boolean) => (isShown = s) };
}

beforeEach(() => {
  world.documents = [];
  world.activeEditor = undefined;
});

describe("connectOpenDocuments", () => {
  it("opens, changes and closes documents it accepts passively (zero getText calls)", () => {
    const docs = new OpenDocuments<never>({ log: () => {}, source: textSourceOf as never });
    const guide = new FakeTextDocument("a.fwmd", "one");
    const other = new FakeTextDocument("b.txt", "two");
    other.languageId = "plaintext";
    world.documents = [guide, other];
    const { api } = fakeShown(true, []);
    const link = connectOpenDocuments(docs as never, api, (d) => d.languageId === "fwmd");
    expect(docs.all().map((d) => d.key)).toEqual(["a.fwmd"]);
    expect(guide.getTextCalls).toEqual([]);

    guide.version = 2;
    guide.text = "one\ntwo";
    world.change.fire({
      document: guide,
      contentChanges: [{ range: { start: pos(0), end: pos(0) }, text: "x" }],
    });
    expect(docs.get("a.fwmd")?.version).toBe(2);
    expect(guide.getTextCalls).toEqual([]);

    // An empty change (a save, a dirty flag) is not an edit; a document that is not accepted is none of its business.
    guide.version = 3;
    world.change.fire({ document: guide, contentChanges: [] });
    expect(docs.get("a.fwmd")?.version).toBe(2);
    world.change.fire({ document: other, contentChanges: [{ range: {}, text: "x" }] });
    expect(docs.get("b.txt")).toBeUndefined();

    // A change event that arrives after the document closed does not bring a record back.
    guide.isClosed = true;
    world.change.fire({
      document: guide,
      contentChanges: [{ range: { start: pos(0), end: pos(0) }, text: "y" }],
    });
    world.close.fire(guide);
    expect(docs.get("a.fwmd")).toBeUndefined();
    link.dispose();
  });

  it("feeds look from the shown tabs and the active editor", () => {
    const docs = new OpenDocuments<never>({ log: () => {}, source: textSourceOf as never });
    const guide = new FakeTextDocument("a.fwmd", "line 0\nline 1");
    world.documents = [guide];
    const editor = { document: guide };
    world.activeEditor = editor;
    const { api } = fakeShown(true, [editor]);
    connectOpenDocuments(docs as never, api, () => true);
    expect(docs.get("a.fwmd")?.look).toEqual({ shown: true, active: true });
    world.activeEditor = undefined;
    world.active.fire(undefined);
    expect(docs.get("a.fwmd")?.look).toEqual({ shown: true, active: false });
  });

  it("a document shown only in a non-text tab has no text editor: shown, not active", () => {
    const docs = new OpenDocuments<never>({ log: () => {}, source: textSourceOf as never });
    const guide = new FakeTextDocument("a.fwmd", "line 0\nline 1");
    world.documents = [guide];
    const shown = fakeShown(false, []);
    connectOpenDocuments(docs as never, shown.api, () => true);
    expect(docs.get("a.fwmd")?.look).toEqual({ shown: false, active: false });
    shown.set(true);
    for (const fn of shown.shown.change) fn();
    expect(docs.get("a.fwmd")?.look).toEqual({ shown: true, active: false });
  });
  it("updates look.visible on visible-range changes and stops listening on dispose", () => {
    const docs = new OpenDocuments<never>({ log: () => {}, source: textSourceOf as never });
    const guide = new FakeTextDocument("a.fwmd", "line 0\nline 1\nline 2");
    world.documents = [guide];
    const editor = {
      document: guide,
      visibleRanges: [{ start: { line: 0 }, end: { line: 1 } }],
    };
    const { api } = fakeShown(true, [editor]);
    const link = connectOpenDocuments(docs as never, api, () => true);
    expect(docs.get("a.fwmd")?.look.visible).toEqual([{ start: 0, end: 1 }]);

    editor.visibleRanges = [{ start: { line: 1 }, end: { line: 2 } }];
    world.visibleRanges.fire({ textEditor: editor, visibleRanges: editor.visibleRanges });
    expect(docs.get("a.fwmd")?.look.visible).toEqual([{ start: 1, end: 2 }]);

    link.dispose();
    editor.visibleRanges = [{ start: { line: 0 }, end: { line: 0 } }];
    world.visibleRanges.fire({ textEditor: editor, visibleRanges: editor.visibleRanges });
    expect(docs.get("a.fwmd")?.look.visible).toEqual([{ start: 1, end: 2 }]);
  });
});

describe("textSourceOf", () => {
  it("reads line ranges via Range without ever calling bare doc.getText() and clamps offsets", () => {
    const doc = new FakeTextDocument("a.md", "first\r\nsecond\nthird");
    const src = textSourceOf(doc as never);
    expect(src.length).toBe(doc.text.length);
    expect(src.lineCount).toBe(3);

    expect(src.offsetAt(-5)).toBe(0);
    expect(src.offsetAt(0)).toBe(0);
    expect(src.offsetAt(1)).toBe(7);
    expect(src.offsetAt(2)).toBe(14);
    expect(src.offsetAt(3)).toBe(doc.text.length);
    expect(src.offsetAt(99)).toBe(doc.text.length);

    expect(src.lineAt(-10)).toBe(0);
    expect(src.lineAt(0)).toBe(0);
    expect(src.lineAt(7)).toBe(1);
    expect(src.lineAt(doc.text.length)).toBe(2);
    expect(src.lineAt(999)).toBe(2);

    expect(src.text(0, 1)).toBe("first\r\n");
    expect(src.text(1, 3)).toBe("second\nthird");
    expect(src.text(2, 2)).toBe("");
    expect(doc.getTextCalls.every((args) => args.length === 1 && args[0] !== undefined)).toBe(true);
  });

  it("handles empty documents cleanly", () => {
    const doc = new FakeTextDocument("empty.md", "");
    const src = textSourceOf(doc as never);
    expect(src.length).toBe(0);
    expect(src.lineCount).toBe(1);
    expect(src.offsetAt(0)).toBe(0);
    expect(src.offsetAt(1)).toBe(0);
    expect(src.lineAt(0)).toBe(0);
    expect(src.text(0, 1)).toBe("");
  });
});
