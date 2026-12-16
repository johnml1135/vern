import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ShownDocuments } from "./features/shown-documents.ts";
import { OpenDocuments } from "./open-documents.ts";
import { connectOpenDocuments } from "./open-documents-adapter.ts";

// A minimal vscode: event emitters and the editor state the adapter reads.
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
    open: emitter(),
    close: emitter(),
    change: emitter(),
    ranges: emitter(),
    selection: emitter(),
    active: emitter(),
    documents: [] as unknown[],
    activeEditor: undefined as unknown,
  };
});

vi.mock("vscode", () => ({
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
    onDidChangeTextEditorVisibleRanges: world.ranges.on,
    onDidChangeTextEditorSelection: world.selection.on,
    onDidChangeActiveTextEditor: world.active.on,
  },
  Disposable: {
    from: (...ds: { dispose(): void }[]) => ({
      dispose: () => ds.forEach((d) => void d.dispose()),
    }),
  },
}));

class FakeTextDocument {
  version = 1;
  isClosed = false;
  languageId = "fwmd";
  readonly uri: { toString(): string };
  readonly path: string;
  text: string;
  constructor(path: string, text: string) {
    this.path = path;
    this.text = text;
    this.uri = { toString: () => path };
  }
  get lineCount() {
    return this.text.split("\n").length;
  }
  getText() {
    return this.text;
  }
  offsetAt(p: { line: number; character: number }) {
    const lines = this.text.split("\n");
    let n = 0;
    for (let i = 0; i < p.line; i++) n += (lines[i]?.length ?? 0) + 1;
    return n + p.character;
  }
}

const pos = (line: number, character = 0) => ({ line, character });

function fakeShown(isShown: boolean, editors: unknown[]) {
  const shown = { change: new Set<() => void>(), editors: new Set<() => void>() };
  const api = {
    isShown: () => isShown,
    textEditors: () => editors,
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
  it("opens, changes and closes documents it accepts, and ignores the others and a closed one", () => {
    const docs = new OpenDocuments<never>({ log: () => {} });
    const reader = docs.reader<string>({ name: "r", read: async () => "x" });
    const quiet: string[] = [];
    reader.onQuiet((d) => quiet.push(`${d.key}@${d.version}`));
    const guide = new FakeTextDocument("a.fwmd", "one");
    const other = new FakeTextDocument("b.txt", "two");
    other.languageId = "plaintext";
    world.documents = [guide, other];
    const { api } = fakeShown(true, []);
    const link = connectOpenDocuments(docs as never, api, (d) => d.languageId === "fwmd");
    expect(docs.all().map((d) => d.key)).toEqual(["a.fwmd"]);
    expect(quiet).toEqual(["a.fwmd@1"]);

    guide.version = 2;
    world.change.fire({
      document: guide,
      contentChanges: [{ range: { start: pos(0), end: pos(0) }, text: "x" }],
    });
    expect(docs.get("a.fwmd")?.version).toBe(2);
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

  it("feeds look from selection and visible-range events, as offsets", () => {
    const docs = new OpenDocuments<never>({ log: () => {} });
    const guide = new FakeTextDocument("a.fwmd", "line 0\nline 1\nline 2\nline 3");
    world.documents = [guide];
    const editor = {
      visibleRanges: [{ start: pos(0), end: pos(1, 3) }],
      // Two cursors: the primary one first.
      selections: [{ active: pos(2, 2) }, { active: pos(0, 1) }],
    };
    world.activeEditor = editor;
    const { api } = fakeShown(true, [editor]);
    connectOpenDocuments(docs as never, api, () => true);
    expect(docs.get("a.fwmd")?.look).toEqual({
      shown: true,
      editors: [{ active: true, visible: [[0, 10]], carets: [16, 1] }],
    });
    editor.visibleRanges = [{ start: pos(2), end: pos(3, 6) }];
    editor.selections = [{ active: pos(3, 1) }];
    world.ranges.fire({ textEditor: { document: guide } });
    expect(docs.get("a.fwmd")?.look.editors[0]).toEqual({
      active: true,
      visible: [[14, 27]],
      carets: [22],
    });
  });

  it("a document shown only in the live Guide editor has no text editor: shown, wholly visible", () => {
    const docs = new OpenDocuments<never>({ log: () => {} });
    const guide = new FakeTextDocument("a.fwmd", "line 0\nline 1");
    world.documents = [guide];
    const shown = fakeShown(false, []);
    connectOpenDocuments(docs as never, shown.api, () => true);
    expect(docs.get("a.fwmd")?.look).toEqual({ shown: false, editors: [] });
    // The tab for the live editor appears: ShownDocuments says so, and the look follows.
    shown.set(true);
    for (const fn of shown.shown.change) fn();
    expect(docs.get("a.fwmd")?.look).toEqual({ shown: true, editors: [] });
  });
});
