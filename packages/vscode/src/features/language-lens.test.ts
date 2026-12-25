import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LanguageHost } from "../language-host.ts";
import { OpenDocuments } from "../open-documents.ts";
import { textSourceOf } from "../open-documents-adapter.ts";
import type { AcceptedShare } from "../spell-controller.ts";

const h = vi.hoisted(() => {
  type Fn = (e: never) => void;
  const emitter = () => {
    const fns = new Set<Fn>();
    return {
      on: (fn: Fn) => {
        fns.add(fn);
        return { dispose: () => void fns.delete(fn) };
      },
      fire: (e?: unknown) => {
        for (const f of [...fns]) f(e as never);
      },
      clear: () => fns.clear(),
    };
  };
  return {
    open: emitter(),
    close: emitter(),
    change: emitter(),
    active: emitter(),
    visibleRanges: emitter(),
    visibleEditorsChanged: emitter(),
    configChange: emitter(),
    documents: [] as unknown[],
    activeEditor: undefined as unknown,
    visibleEditors: [] as unknown[],
    hoverProviders: [] as { provideHover: (...a: never[]) => Promise<unknown> }[],
    codeLensProviders: [] as { provideCodeLenses: (...a: never[]) => unknown }[],
    config: {
      "vern.languageLens": { enabled: false, codeLens: false },
      "vern.spell": { debounceMs: 0, enabled: true },
      "vern.vernacular": {} as Record<string, unknown>,
      vern: {
        "analysis.documentSelector": [{ language: "markdown" }, { language: "plaintext" }],
      },
    },
    nextTypeId: 1,
    readBlockCalls: [] as { index: number; checkAnyway: unknown }[],
  };
});

vi.mock("@vern/extract", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vern/extract")>();
  return {
    ...actual,
    readBlockSteps: vi.fn((source, outline, index, options) => {
      h.readBlockCalls.push({ index, checkAnyway: options?.checkAnyway });
      return actual.readBlockSteps(source, outline, index, options);
    }),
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
  class Hover {
    contents: unknown;
    range: unknown;
    constructor(contents: unknown, range: unknown) {
      this.contents = contents;
      this.range = range;
    }
  }
  class CodeLens {
    range: unknown;
    command: unknown;
    constructor(range: unknown, command: unknown) {
      this.range = range;
      this.command = command;
    }
  }
  class ThemeColor {
    readonly id: string;
    constructor(id: string) {
      this.id = id;
    }
  }
  class EventEmitter<T> {
    readonly #fns = new Set<(e: T) => void>();
    readonly event = (fn: (e: T) => void) => {
      this.#fns.add(fn);
      return { dispose: () => void this.#fns.delete(fn) };
    };
    fire(e?: T) {
      for (const f of [...this.#fns]) f(e as T);
    }
    dispose() {
      this.#fns.clear();
    }
  }
  const none = () => ({ dispose() {} });
  return {
    Position,
    Range,
    Hover,
    CodeLens,
    ThemeColor,
    EventEmitter,
    StatusBarAlignment: { Left: 1, Right: 2 },
    ConfigurationTarget: { Global: 1, Workspace: 2 },
    Disposable: {
      from: (...ds: { dispose(): void }[]) => ({
        dispose: () => ds.forEach((d) => void d.dispose()),
      }),
    },
    languages: {
      registerHoverProvider: (
        _s: unknown,
        p: { provideHover: (...a: never[]) => Promise<unknown> },
      ) => {
        h.hoverProviders.push(p);
        return none();
      },
      registerCodeLensProvider: (
        _s: unknown,
        p: { provideCodeLenses: (...a: never[]) => unknown },
      ) => {
        h.codeLensProviders.push(p);
        return none();
      },
    },
    commands: { registerCommand: none },
    window: {
      get activeTextEditor() {
        return h.activeEditor;
      },
      get visibleTextEditors() {
        return h.visibleEditors;
      },
      onDidChangeActiveTextEditor: h.active.on,
      onDidChangeTextEditorVisibleRanges: h.visibleRanges.on,
      onDidChangeVisibleTextEditors: h.visibleEditorsChanged.on,
      createStatusBarItem: () => ({
        text: "",
        tooltip: "",
        command: undefined,
        shown: false,
        show() {
          this.shown = true;
        },
        hide() {
          this.shown = false;
        },
        dispose() {},
      }),
      createTextEditorDecorationType: (opts: unknown) => ({
        id: h.nextTypeId++,
        opts,
        dispose: vi.fn(),
      }),
      showInformationMessage: async () => undefined,
      showErrorMessage: async () => undefined,
    },
    workspace: {
      get textDocuments() {
        return h.documents;
      },
      workspaceFolders: undefined,
      getWorkspaceFolder: () => undefined,
      getConfiguration: (section?: string) => {
        const table =
          (h.config[section as keyof typeof h.config] as Record<string, unknown> | undefined) ?? {};
        return {
          get: <T>(key: string) => table[key] as T,
          inspect: (key: string) => ({
            globalValue: table[key],
            workspaceValue: undefined,
            workspaceFolderValue: undefined,
          }),
          update: async () => undefined,
        };
      },
      onDidOpenTextDocument: h.open.on,
      onDidCloseTextDocument: h.close.on,
      onDidChangeTextDocument: h.change.on,
      onDidChangeConfiguration: h.configChange.on,
    },
  };
});

import * as vscode from "vscode";
import { Editors } from "./editors.ts";
import { register } from "./language-lens.ts";
import type { ShownDocuments } from "./shown-documents.ts";

class MockTextDocument {
  version = 1;
  isClosed = false;
  languageId: string;
  readonly uri: { toString(): string; fsPath: string; scheme: string };
  text: string;
  readonly getTextCalls: (vscode.Range | undefined)[] = [];

  constructor(path: string, text: string, languageId = "markdown") {
    this.text = text;
    this.languageId = languageId;
    this.uri = { toString: () => `file://${path}`, fsPath: path, scheme: "file" };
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

  get lineCount(): number {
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
      range: new vscode.Range(new vscode.Position(line, 0), new vscode.Position(line, end - start)),
    };
  }

  offsetAt(pos: { line: number; character: number }): number {
    const starts = this.lineStarts();
    const base = starts[Math.min(Math.max(0, pos.line), starts.length - 1)] ?? 0;
    return Math.min(this.text.length, base + pos.character);
  }

  positionAt(offset: number): vscode.Position {
    const clamped = Math.max(0, Math.min(offset, this.text.length));
    const starts = this.lineStarts();
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] as number) <= clamped) lo = mid;
      else hi = mid - 1;
    }
    return new vscode.Position(lo, clamped - (starts[lo] as number));
  }

  getText(range?: vscode.Range): string {
    this.getTextCalls.push(range);
    if (!range) return this.text;
    return this.text.slice(this.offsetAt(range.start), this.offsetAt(range.end));
  }
}

class FakeEditor {
  readonly document: MockTextDocument;
  visibleRanges: vscode.Range[];
  readonly decorations = new Map<unknown, vscode.Range[]>();

  constructor(document: MockTextDocument, visibleRanges: vscode.Range[]) {
    this.document = document;
    this.visibleRanges = visibleRanges;
  }

  setDecorations(type: unknown, ranges: vscode.Range[]) {
    this.decorations.set(type, ranges);
  }
}

const decoratedLines = (editor: FakeEditor): number[] =>
  [...editor.decorations.values()]
    .flat()
    .map((r) => r.start.line)
    .sort((a, b) => a - b);

const uniqueDecoratedLines = (editor: FakeEditor): number[] => [...new Set(decoratedLines(editor))];

function makeToken() {
  const listeners = new Set<() => void>();
  const dispose = vi.fn(() => listeners.clear());
  const token = {
    isCancellationRequested: false,
    onCancellationRequested: (fn: () => void) => {
      listeners.add(fn);
      return { dispose };
    },
    cancel() {
      this.isCancellationRequested = true;
      for (const fn of [...listeners]) fn();
    },
  };
  return { token, dispose };
}

function setup(
  opts: {
    hasProject?: boolean;
    lensEnabled?: boolean;
    sourcesResolver?: LanguageHost["sourcesResolver"];
    vernacularFor?: LanguageHost["vernacularFor"];
    defaultLang?: string;
  } = {},
) {
  h.hoverProviders.length = 0;
  h.codeLensProviders.length = 0;
  h.documents = [];
  h.activeEditor = undefined;
  h.visibleEditors = [];
  h.readBlockCalls.length = 0;
  h.config["vern.languageLens"] = { enabled: opts.lensEnabled ?? false, codeLens: false };
  h.config["vern.spell"] = { debounceMs: 0, enabled: true };
  h.config["vern.vernacular"] = {};

  let projectOpen = opts.hasProject ?? true;
  const lang = opts.defaultLang ?? "ta";
  const onChange = new vscode.EventEmitter<void>();
  const onAccepted = new vscode.EventEmitter<{
    document: vscode.TextDocument;
    share: AcceptedShare | undefined;
  }>();
  const onShown = new vscode.EventEmitter<void>();
  const onEditors = new vscode.EventEmitter<void>();

  const openDocs = new OpenDocuments<vscode.TextDocument>({ log: () => {}, source: textSourceOf });
  const editors = new Editors();
  const textEditors = (doc: vscode.TextDocument) =>
    (h.visibleEditors as FakeEditor[]).filter(
      (e) => e.document.uri.toString() === doc.uri.toString(),
    ) as unknown as vscode.TextEditor[];
  const shown = {
    editors,
    views: (doc: vscode.TextDocument) => [
      ...textEditors(doc),
      ...editors
        .live()
        .filter(
          (e) => e.visibleRanges.length > 0 && e.document.uri.toString() === doc.uri.toString(),
        ),
    ],
    isShown: (doc: vscode.TextDocument) =>
      h.visibleEditors.some((e) => (e as FakeEditor).document === (doc as unknown)) ||
      editors.live().some((e) => e.document === (doc as unknown)),
    documents: () =>
      (h.visibleEditors as FakeEditor[]).map((e) => e.document as unknown as vscode.TextDocument),
    textEditors,
    onDidChangeShown: onShown.event,
    onDidChangeEditors: onEditors.event,
    dispose: () => {},
  } as unknown as ShownDocuments;
  editors.onDidChangeVisible(() => onEditors.fire());

  const languages: LanguageHost = {
    sourcesResolver: opts.sourcesResolver ?? (async () => () => ({ default: lang })),
    invalidate: () => {},
    resolve: async () => undefined,
    vernacularFor: opts.vernacularFor ?? (async () => ({ appearance: {}, fonts: {} })),
  };

  const subs: vscode.Disposable[] = [];
  const feature = register({ subscriptions: subs, extensionPath: "/nonexistent" } as never, {
    shown,
    analysis: () => ({ isVernDocument: () => true }) as never,
    languages,
    hasProject: () => projectOpen,
    writingSystems: () => [
      { id: "ta", kind: "vern" },
      { id: "en", kind: "analysis" },
    ],
    onChange: onChange.event,
    onAccepted: onAccepted.event,
    openDocs,
  });

  const hoverProvider = h.hoverProviders.at(-1);
  if (!hoverProvider) throw new Error("expected hover provider");

  return {
    feature,
    openDocs,
    editors,
    hoverProvider,
    onChange,
    onAccepted,
    onShown,
    onEditors,
    setProjectOpen: (v: boolean) => {
      projectOpen = v;
    },
    dispose: () => {
      for (const s of subs) s.dispose();
      openDocs.dispose();
    },
  };
}

/** Builds a 4-block Markdown document where blocks 0 and 2/3 are separated by an off-screen block 1. */
function makeMultiBlockDoc() {
  const pad = "\n".repeat(45);
  // Block 0: lines 0..46 ("alpha")
  // Block 1: lines 47..93 ("beta") — stays off-screen when viewing line 0 or line 141
  // Block 2: lines 94..140 ("mid")
  // Block 3: line 141 ("gamma")
  return new MockTextDocument(
    "/multi.md",
    `alpha\n\n${pad}beta\n\n${pad}mid\n\n${pad}gamma`,
    "markdown",
  );
}

describe("features/language-lens (Step 3)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    h.open.clear();
    h.close.clear();
    h.change.clear();
    h.active.clear();
    h.visibleRanges.clear();
    h.visibleEditorsChanged.clear();
    h.configChange.clear();
  });

  it("never calls bare doc.getText() and reads only blocks intersecting visibleRanges ± 40 lines", async () => {
    const t = setup();
    const doc = makeMultiBlockDoc();
    const editor = new FakeEditor(doc, [
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(2, 0)),
    ]);
    h.documents = [doc];
    h.visibleEditors = [editor];
    h.activeEditor = editor;

    t.openDocs.open(doc as never);
    h.open.fire(doc);
    await vi.advanceTimersByTimeAsync(10);

    expect(doc.getTextCalls.length).toBeGreaterThan(0);
    expect(doc.getTextCalls.every((r) => r instanceof vscode.Range)).toBe(true);
    // Visible range [0..2] ± 40 = [0..42], which only intersects block 0 (off-screen blocks 1..3 untouched).
    expect(h.readBlockCalls.map((c) => c.index)).toEqual([0]);
    expect(h.readBlockCalls.every((c) => c.checkAnyway === false)).toBe(true);
    expect(uniqueDecoratedLines(editor)).toEqual([0]);

    // Scroll down to line 141 (block 3): only blocks 2 & 3 are read; off-screen block 1 stays untouched.
    h.readBlockCalls.length = 0;
    editor.visibleRanges = [
      new vscode.Range(new vscode.Position(141, 0), new vscode.Position(141, 5)),
    ];
    h.visibleRanges.fire({ textEditor: editor, visibleRanges: editor.visibleRanges });
    await vi.advanceTimersByTimeAsync(10);

    expect(doc.getTextCalls.every((r) => r instanceof vscode.Range)).toBe(true);
    expect(h.readBlockCalls.map((c) => c.index)).toEqual([2, 3]);
    expect(uniqueDecoratedLines(editor)).toEqual([141]);
    t.dispose();
  });

  it("reuses Block.key block-relative cache across scrolls and after an edit above an unchanged block", async () => {
    const t = setup();
    const doc = makeMultiBlockDoc();
    const editor = new FakeEditor(doc, [
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(2, 0)),
    ]);
    h.documents = [doc];
    h.visibleEditors = [editor];
    h.activeEditor = editor;

    t.openDocs.open(doc as never);
    h.open.fire(doc);
    await vi.advanceTimersByTimeAsync(10);
    expect(h.readBlockCalls.map((c) => c.index)).toEqual([0]);

    // Scroll to block 3 (line 141).
    editor.visibleRanges = [
      new vscode.Range(new vscode.Position(141, 0), new vscode.Position(141, 5)),
    ];
    h.visibleRanges.fire({ textEditor: editor, visibleRanges: editor.visibleRanges });
    await vi.advanceTimersByTimeAsync(10);
    expect(h.readBlockCalls.map((c) => c.index)).toEqual([0, 2, 3]);
    expect(uniqueDecoratedLines(editor)).toEqual([141]);

    // Scroll back to block 0 and then back to block 3: zero additional block reads (both cached!).
    h.readBlockCalls.length = 0;
    editor.visibleRanges = [new vscode.Range(new vscode.Position(0, 0), new vscode.Position(2, 0))];
    h.visibleRanges.fire({ textEditor: editor, visibleRanges: editor.visibleRanges });
    await vi.advanceTimersByTimeAsync(10);
    editor.visibleRanges = [
      new vscode.Range(new vscode.Position(141, 0), new vscode.Position(141, 5)),
    ];
    h.visibleRanges.fire({ textEditor: editor, visibleRanges: editor.visibleRanges });
    await vi.advanceTimersByTimeAsync(10);
    expect(h.readBlockCalls).toEqual([]);

    // Edit ABOVE blocks 2 & 3 (insert two lines at the top of the document): blocks shift by +2 lines
    // with identical Block.key, so painted ranges shift cleanly without re-reading those blocks!
    doc.text = `inserted\n\n${doc.text}`;
    doc.version = 2;
    t.openDocs.change(doc as never, []);
    editor.visibleRanges = [
      new vscode.Range(new vscode.Position(143, 0), new vscode.Position(143, 5)),
    ];
    h.change.fire({ document: doc, contentChanges: [{ range: {}, text: "inserted\n\n" }] });
    await vi.advanceTimersByTimeAsync(10);

    expect(h.readBlockCalls).toEqual([]);
    expect(uniqueDecoratedLines(editor)).toEqual([143]);
    t.dispose();
  });

  it("clears block cache on openDocs.invalidate() and deps.onChange", async () => {
    const t = setup();
    const doc = new MockTextDocument("/one.md", "alpha", "markdown");
    const editor = new FakeEditor(doc, [
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 5)),
    ]);
    h.documents = [doc];
    h.visibleEditors = [editor];
    h.activeEditor = editor;
    t.openDocs.open(doc as never);
    h.open.fire(doc);
    await vi.advanceTimersByTimeAsync(10);
    expect(h.readBlockCalls).toHaveLength(1);

    // Same block is cached across scroll refresh until invalidated.
    h.readBlockCalls.length = 0;
    h.visibleRanges.fire({ textEditor: editor, visibleRanges: editor.visibleRanges });
    await vi.advanceTimersByTimeAsync(10);
    expect(h.readBlockCalls).toHaveLength(0);

    // openDocs.invalidate() clears cache and triggers fresh read.
    t.openDocs.invalidate();
    await vi.advanceTimersByTimeAsync(10);
    expect(h.readBlockCalls).toHaveLength(1);

    // deps.onChange also clears cache and triggers fresh read.
    h.readBlockCalls.length = 0;
    t.onChange.fire();
    await vi.advanceTimersByTimeAsync(10);
    expect(h.readBlockCalls).toHaveLength(1);
    t.dispose();
  });

  it("clears decorations cleanly on an empty document (indexAt === -1)", async () => {
    const t = setup({ lensEnabled: true });
    const doc = new MockTextDocument("/empty.md", "alpha", "markdown");
    const editor = new FakeEditor(doc, [
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 5)),
    ]);
    h.documents = [doc];
    h.visibleEditors = [editor];
    h.activeEditor = editor;
    t.openDocs.open(doc as never);
    h.open.fire(doc);
    await vi.advanceTimersByTimeAsync(10);
    expect(decoratedLines(editor)).toEqual([0, 0]);

    doc.text = "";
    doc.version = 2;
    t.openDocs.change(doc as never, []);
    editor.visibleRanges = [new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 0))];
    h.change.fire({ document: doc, contentChanges: [{ range: {}, text: "" }] });
    await vi.advanceTimersByTimeAsync(10);

    expect(decoratedLines(editor)).toEqual([]);
    expect(t.feature.statusText()).toBe("");
    t.dispose();
  });

  it("yields no spans for an oversize block (>100 KB line) without throwing or triggering checkAnyway", async () => {
    const t = setup();
    const doc = new MockTextDocument("/huge.txt", "a".repeat(100_050), "plaintext");
    const editor = new FakeEditor(doc, [
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 10)),
    ]);
    h.documents = [doc];
    h.visibleEditors = [editor];
    h.activeEditor = editor;
    t.openDocs.open(doc as never);
    h.open.fire(doc);
    await vi.advanceTimersByTimeAsync(10);

    expect(h.readBlockCalls).toEqual([{ index: 0, checkAnyway: false }]);
    expect(decoratedLines(editor)).toEqual([]);
    expect(t.feature.statusText()).toBe("");
    t.dispose();
  });

  it("async language-lens hover respects CancellationToken, disposes listener, and returns undefined on edit or !hasProject()", async () => {
    let releaseResolver: () => void = () => {};
    let startedResolver: () => void = () => {};
    let resolverStarted = new Promise<void>((r) => (startedResolver = r));
    let gate = new Promise<void>((r) => (releaseResolver = r));

    const t = setup({
      lensEnabled: true,
      sourcesResolver: async () => {
        startedResolver();
        await gate;
        return () => ({ default: "ta" });
      },
    });
    const doc = new MockTextDocument("/hover.md", "vanakkam", "markdown");
    h.documents = [doc];
    t.openDocs.open(doc as never);

    // 1. Happy path returns **ta** ((assumed) primary) and disposes token listener.
    const t1 = makeToken();
    const p1 = t.hoverProvider.provideHover(
      doc as never,
      new vscode.Position(0, 2) as never,
      t1.token as never,
    );
    await resolverStarted;
    releaseResolver();
    const h1 = (await p1) as vscode.Hover | undefined;
    expect(h1).toBeDefined();
    expect(h1?.contents).toBe("**ta** ((assumed) primary)");
    expect(t1.dispose).toHaveBeenCalledTimes(1);
    expect(doc.getTextCalls.every((r) => r instanceof vscode.Range)).toBe(true);

    // 2. CancellationToken aborts in-flight hover and disposes listener.
    resolverStarted = new Promise<void>((r) => (startedResolver = r));
    gate = new Promise<void>((r) => (releaseResolver = r));
    const t2 = makeToken();
    const p2 = t.hoverProvider.provideHover(
      doc as never,
      new vscode.Position(0, 2) as never,
      t2.token as never,
    );
    await resolverStarted;
    t2.token.cancel();
    releaseResolver();
    expect(await p2).toBeUndefined();
    expect(t2.dispose).toHaveBeenCalledTimes(1);

    // 3. Edit mid-hover returns undefined.
    resolverStarted = new Promise<void>((r) => (startedResolver = r));
    gate = new Promise<void>((r) => (releaseResolver = r));
    const t3 = makeToken();
    const p3 = t.hoverProvider.provideHover(
      doc as never,
      new vscode.Position(0, 2) as never,
      t3.token as never,
    );
    await resolverStarted;
    doc.text = "edited";
    doc.version = 2;
    t.openDocs.change(doc as never, []);
    releaseResolver();
    expect(await p3).toBeUndefined();
    expect(t3.dispose).toHaveBeenCalledTimes(1);

    // 4. Project closed mid-hover (#494) returns undefined.
    resolverStarted = new Promise<void>((r) => (startedResolver = r));
    gate = new Promise<void>((r) => (releaseResolver = r));
    const t4 = makeToken();
    const p4 = t.hoverProvider.provideHover(
      doc as never,
      new vscode.Position(0, 2) as never,
      t4.token as never,
    );
    await resolverStarted;
    t.setProjectOpen(false);
    releaseResolver();
    expect(await p4).toBeUndefined();
    expect(t4.dispose).toHaveBeenCalledTimes(1);
    t.dispose();
  });

  it("close-project (#494) clears decorations, status bar text, and caches", async () => {
    const t = setup({ lensEnabled: true });
    const doc = new MockTextDocument("/close.md", "vanakkam", "markdown");
    const editor = new FakeEditor(doc, [
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 8)),
    ]);
    h.documents = [doc];
    h.visibleEditors = [editor];
    h.activeEditor = editor;
    t.openDocs.open(doc as never);
    h.open.fire(doc);
    await vi.advanceTimersByTimeAsync(10);

    expect(decoratedLines(editor)).toEqual([0, 0]);
    expect(t.feature.statusText()).toContain("ta");

    // Close project: hasProject becomes false and onChange fires.
    t.setProjectOpen(false);
    t.onChange.fire();
    expect(decoratedLines(editor)).toEqual([]);
    expect(t.feature.statusText()).toBe("");

    // Reopening project re-reads from scratch (cache was cleared).
    h.readBlockCalls.length = 0;
    t.setProjectOpen(true);
    t.onChange.fire();
    await vi.advanceTimersByTimeAsync(10);
    expect(h.readBlockCalls).toHaveLength(1);
    expect(decoratedLines(editor)).toEqual([0, 0]);
    t.dispose();
  });

  it("skips hidden (non-visible) open documents without reading them", async () => {
    const t = setup();
    const hiddenDoc = new MockTextDocument("/hidden.md", "vanakkam", "markdown");
    h.documents = [hiddenDoc];
    h.visibleEditors = [];
    h.activeEditor = undefined;

    t.openDocs.open(hiddenDoc as never);
    h.open.fire(hiddenDoc);
    await vi.advanceTimersByTimeAsync(10);

    // Edit on hidden doc also does not read it.
    hiddenDoc.text = "changed";
    hiddenDoc.version = 2;
    t.openDocs.change(hiddenDoc as never, []);
    h.change.fire({ document: hiddenDoc, contentChanges: [{ range: {}, text: "changed" }] });
    await vi.advanceTimersByTimeAsync(10);

    expect(hiddenDoc.getTextCalls).toEqual([]);
    expect(h.readBlockCalls).toEqual([]);
    t.dispose();
  });

  it("passes front-matter headText (not full body) to sourcesResolver and vernacularFor, and updates status on onAccepted", async () => {
    const seenResolverTexts: string[] = [];
    const seenVernacularTexts: string[] = [];
    const t = setup({
      sourcesResolver: async () => (file) => {
        seenResolverTexts.push(file.text);
        return { default: "ta" };
      },
      vernacularFor: async (file) => {
        seenVernacularTexts.push(file.text);
        return { appearance: {}, fonts: {} };
      },
    });
    const pad = "\n".repeat(60);
    const bodyMarker = "BODY_TAIL_MARKER";
    const doc = new MockTextDocument(
      "/story.fwmd",
      `---\nfwmd: 1\nvernacular: ta\n---\n\n${pad}${bodyMarker}\n\n[vanakkam]{.v}`,
      "markdown",
    );
    const lastLine = doc.lineCount - 1;
    const editor = new FakeEditor(doc, [
      new vscode.Range(new vscode.Position(lastLine, 0), new vscode.Position(lastLine, 14)),
    ]);
    h.documents = [doc];
    h.visibleEditors = [editor];
    h.activeEditor = editor;

    t.openDocs.open(doc as never);
    h.open.fire(doc);
    await vi.advanceTimersByTimeAsync(10);

    expect(seenResolverTexts.length).toBeGreaterThan(0);
    expect(seenResolverTexts.every((txt) => !txt.includes(bodyMarker))).toBe(true);
    expect(seenVernacularTexts.length).toBeGreaterThan(0);
    expect(seenVernacularTexts.every((txt) => !txt.includes(bodyMarker))).toBe(true);
    expect(t.feature.statusText()).toContain("not checked yet");

    t.onAccepted.fire({
      document: doc as never,
      share: { counts: [{ language: "ta", chars: 8, words: 1 }], unknown: 1, complete: true },
    });
    expect(t.feature.statusText()).toContain("of words known");
    t.dispose();
  });

  it("sends vern.lens underlines with palette ThemeColors to FWMD 0.8.0 Rich editors and clears on disable, close, and project close", async () => {
    const t = setup({ lensEnabled: true });
    const doc = new MockTextDocument(
      "/rich.fw.md",
      "[vanakkam]{lang=ta} [hello]{lang=en}",
      "markdown",
    );
    const liveCalls: {
      uri: string;
      owner: string;
      ranges: { range: vscode.Range; style: string; color?: string }[];
    }[] = [];
    const rangeListeners = new Set<(e: unknown) => void>();
    const liveEditor = {
      document: doc,
      documentVersion: 1,
      selection: { start: new vscode.Position(0, 0), end: new vscode.Position(0, 0) },
      visibleRanges: [new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 36))],
      viewColumn: 1,
    };
    const noopEvent = () => ({ dispose() {} });
    t.editors.attach({
      apiVersion: 1,
      visibleLiveEditors: [liveEditor],
      getActiveLiveEditor: () => liveEditor,
      revealRange: async () => true,
      onDidChangeVisibleLiveEditors: noopEvent,
      onDidChangeActiveLiveEditor: noopEvent,
      onDidChangeLiveEditorSelection: noopEvent,
      onDidChangeLiveEditorVisibleRanges: (fn: (e: unknown) => void) => {
        rangeListeners.add(fn);
        return { dispose: () => void rangeListeners.delete(fn) };
      },
      setDecorations: (
        uri: { toString(): string } | string,
        owner: string,
        ranges: { range: vscode.Range; style: string; color?: string }[],
      ) => {
        liveCalls.push({ uri: typeof uri === "string" ? uri : uri.toString(), owner, ranges });
      },
    });
    h.documents = [doc];
    t.openDocs.open(doc as never);
    h.open.fire(doc);
    await vi.advanceTimersByTimeAsync(10);

    const painted = liveCalls.filter((c) => c.owner === "vern.lens").at(-1);
    expect(painted?.uri).toBe(doc.uri.toString());
    expect(painted?.ranges.map((r) => [r.style, r.color])).toEqual([
      ["underline", "charts.blue"],
      ["underline", "charts.orange"],
    ]);

    // Toggling the lens off clears vern.lens.
    liveCalls.length = 0;
    h.config["vern.languageLens"] = { enabled: false, codeLens: false };
    h.configChange.fire({ affectsConfiguration: (s: string) => s === "vern.languageLens" });
    expect(liveCalls.filter((c) => c.owner === "vern.lens").at(-1)?.ranges).toEqual([]);

    // Re-enabling redraws from cached state.
    liveCalls.length = 0;
    h.config["vern.languageLens"] = { enabled: true, codeLens: false };
    h.configChange.fire({ affectsConfiguration: (s: string) => s === "vern.languageLens" });
    expect(liveCalls.filter((c) => c.owner === "vern.lens").at(-1)?.ranges).toHaveLength(2);

    // Closing the project clears vern.lens.
    liveCalls.length = 0;
    t.setProjectOpen(false);
    t.onChange.fire();
    expect(liveCalls.filter((c) => c.owner === "vern.lens").at(-1)?.ranges).toEqual([]);

    // Reopen project, then close document -> clears vern.lens.
    t.setProjectOpen(true);
    t.onChange.fire();
    await vi.advanceTimersByTimeAsync(10);
    liveCalls.length = 0;
    h.close.fire(doc);
    expect(liveCalls.filter((c) => c.owner === "vern.lens").at(-1)?.ranges).toEqual([]);

    // Reopen via multi-block doc side-by-side with a plain text editor, scroll Rich editor, and dispose.
    const pad = "\n".repeat(45);
    const splitDoc = new MockTextDocument(
      "/split.fw.md",
      `[vanakkam]{lang=ta}\n\n${pad}[hello]{lang=en}`,
      "markdown",
    );
    const lastLine = splitDoc.lineCount - 1;
    const plain = new FakeEditor(splitDoc, [
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 19)),
    ]);
    liveEditor.document = splitDoc;
    liveEditor.visibleRanges = [
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 19)),
    ];
    h.documents = [splitDoc];
    h.visibleEditors = [plain];
    liveCalls.length = 0;
    t.openDocs.open(splitDoc as never);
    h.open.fire(splitDoc);
    await vi.advanceTimersByTimeAsync(10);
    expect(uniqueDecoratedLines(plain)).toEqual([0]);
    expect(
      liveCalls
        .filter((c) => c.owner === "vern.lens")
        .at(-1)
        ?.ranges.map((r) => [r.range.start.line, r.color]),
    ).toEqual([[0, "charts.blue"]]);

    // Scroll Rich editor to the second block -> repaints live underlines to line 46.
    liveCalls.length = 0;
    liveEditor.visibleRanges = [
      new vscode.Range(new vscode.Position(lastLine, 0), new vscode.Position(lastLine, 16)),
    ];
    for (const fn of rangeListeners) fn(liveEditor);
    await vi.advanceTimersByTimeAsync(10);
    expect(
      liveCalls
        .filter((c) => c.owner === "vern.lens")
        .at(-1)
        ?.ranges.map((r) => [r.range.start.line, r.color]),
    ).toEqual([[lastLine, "charts.orange"]]);

    // Disposing the feature clears vern.lens for every tracked live-decorated document.
    liveCalls.length = 0;
    t.dispose();
    const clearedOnDispose = liveCalls.filter((c) => c.owner === "vern.lens").at(-1);
    expect(clearedOnDispose?.uri).toBe(splitDoc.uri.toString());
    expect(clearedOnDispose?.ranges).toEqual([]);
  });

  it("ignores FWMD 0.7 without setDecorations when drawing lens on a Rich editor", async () => {
    const t = setup({ lensEnabled: true });
    const doc = new MockTextDocument("/rich-07.fw.md", "[vanakkam]{lang=ta}", "markdown");
    const liveEditor = {
      document: doc,
      documentVersion: 1,
      selection: { start: new vscode.Position(0, 0), end: new vscode.Position(0, 0) },
      visibleRanges: [new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 19))],
      viewColumn: 1,
    };
    const noopEvent = () => ({ dispose() {} });
    t.editors.attach({
      apiVersion: 1,
      visibleLiveEditors: [liveEditor],
      getActiveLiveEditor: () => liveEditor,
      revealRange: async () => true,
      onDidChangeVisibleLiveEditors: noopEvent,
      onDidChangeActiveLiveEditor: noopEvent,
      onDidChangeLiveEditorSelection: noopEvent,
      onDidChangeLiveEditorVisibleRanges: noopEvent,
    });
    expect(t.editors.hasLiveDecorations()).toBe(false);
    h.documents = [doc];
    t.openDocs.open(doc as never);
    h.open.fire(doc);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.feature.statusText()).toContain("ta");
    t.dispose();
  });
});
