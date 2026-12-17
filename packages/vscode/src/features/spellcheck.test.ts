import type { PanGlossEngine, RoutedWord } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in for the vscode module: just what features/spellcheck.ts touches.
const h = vi.hoisted(() => {
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const on = (name: string) => (fn: (e: unknown) => void) => {
    listeners[name] = [...(listeners[name] ?? []), fn];
    return { dispose: () => {} };
  };
  const state = {
    config: { enabled: true, debounceMs: 500 } as Record<string, unknown>,
    docs: [] as unknown[],
    diagnostics: new Map<string, unknown[]>(),
    provider: undefined as undefined | { provideCodeActions(...a: unknown[]): Promise<unknown[]> },
    commands: new Map<string, (...a: never[]) => unknown>(),
    root: undefined as string | undefined,
    active: undefined as unknown,
    noEngine: false,
    maxSet: 0,
    messages: [] as string[],
    warnings: [] as { message: string; buttons: string[] }[],
    /** The editors showing a document, and what was last drawn in each (`setDecorations` of the marks type). */
    editors: [] as {
      document: { uri: { toString(): string } };
      setDecorations(t: unknown, r: unknown[]): void;
    }[],
    painted: [] as unknown[][],
    /** What `IgnoreLists.compare` answers per list kind for a changed file (default: never loaded). */
    compare: {} as Record<string, (path: string) => unknown>,
  };
  return { listeners, on, state };
});

vi.mock("vscode", () => ({
  Uri: { parse: (s: string) => ({ toString: () => s }) },
  ThemeColor: class {
    id: string;
    constructor(id: string) {
      this.id = id;
    }
  },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Diagnostic: class {
    source?: string;
    code?: string;
    range: unknown;
    message: string;
    severity: number;
    constructor(range: unknown, message: string, severity: number) {
      this.range = range;
      this.message = message;
      this.severity = severity;
    }
  },
  Range: class {
    start: unknown;
    end: unknown;
    constructor(start: unknown, end: unknown) {
      this.start = start;
      this.end = end;
    }
  },
  CodeAction: class {
    title: string;
    kind: string;
    edit?: { edits: [unknown, string][] };
    command?: { command: string; arguments?: unknown[] };
    constructor(title: string, kind: string) {
      this.title = title;
      this.kind = kind;
    }
  },
  EventEmitter: class {
    #listeners: ((e?: unknown) => void)[] = [];
    event = (l: (e?: unknown) => void) => {
      this.#listeners.push(l);
      return { dispose: () => {} };
    };
    fire(e?: unknown) {
      for (const l of this.#listeners) l(e);
    }
    dispose() {}
  },
  Selection: class {
    start: unknown;
    end: unknown;
    active: unknown;
    constructor(start: unknown, end: unknown) {
      this.start = start;
      this.end = end;
      this.active = end;
    }
  },
  TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
  CodeActionKind: { QuickFix: "quickfix", SourceFixAll: "source.fixAll" },
  WorkspaceEdit: class {
    edits: [unknown, string][] = [];
    replace(_u: unknown, _r: unknown, text: string) {
      this.edits.push([_r, text]);
    }
  },
  commands: {
    registerCommand: (name: string, fn: (...a: never[]) => unknown) => {
      h.state.commands.set(name, fn);
      return { dispose: () => {} };
    },
  },
  languages: {
    createDiagnosticCollection: () => ({
      set: (uri: { toString(): string }, d: unknown[]) => {
        h.state.maxSet = Math.max(h.state.maxSet, d.length);
        h.state.diagnostics.set(uri.toString(), d);
      },
      delete: (uri: { toString(): string }) => h.state.diagnostics.delete(uri.toString()),
      dispose: () => {},
    }),
    registerCodeActionsProvider: (_s: unknown, p: never) => {
      h.state.provider = p;
      return { dispose: () => {} };
    },
  },
  window: {
    get activeTextEditor() {
      return h.state.active;
    },
    showInformationMessage: (m: string) => {
      h.state.messages.push(m);
      return Promise.resolve(undefined);
    },
    showWarningMessage: (m: string, ...buttons: string[]) => {
      h.state.warnings.push({ message: m, buttons });
      return Promise.resolve(undefined);
    },
    get visibleTextEditors() {
      return h.state.editors;
    },
    createTextEditorDecorationType: () => ({ dispose: () => {} }),
    onDidChangeTextEditorVisibleRanges: h.on("visible"),
    onDidChangeVisibleTextEditors: h.on("shown"),
  },
  workspace: {
    getConfiguration: () => ({ get: (k: string) => h.state.config[k] }),
    getWorkspaceFolder: () => (h.state.root ? { uri: { fsPath: h.state.root } } : undefined),
    workspaceFolders: undefined,
    asRelativePath: (p: string) => p,
    createFileSystemWatcher: () => ({
      onDidChange: h.on("watchChange"),
      onDidCreate: h.on("watchCreate"),
      onDidDelete: h.on("watchDelete"),
      dispose: () => {},
    }),
    get textDocuments() {
      return h.state.docs;
    },
    onDidOpenTextDocument: h.on("open"),
    onDidChangeTextDocument: h.on("change"),
    onDidCloseTextDocument: h.on("close"),
    onDidDeleteFiles: h.on("deleteFiles"),
    onDidRenameFiles: h.on("renameFiles"),
    onDidChangeConfiguration: h.on("config"),
  },
}));

// The list files have their own tests; here they are in memory, so no real I/O runs under fake timers.
vi.mock("../spell-ignore.ts", () => ({
  ignoreFilePath: (root: string, lang?: string) =>
    `${root}/.pangloss/ignore.${lang ?? "default"}.txt`,
  wordsFilePath: (root: string, lang?: string) =>
    `${root}/.pangloss/words.${lang ?? "default"}.txt`,
  IgnoreLists: class {
    sets = new Map<string, Set<string>>();
    kind: string;
    constructor(kind = "ignore") {
      this.kind = kind;
    }
    async compare(path: string) {
      return h.state.compare[this.kind]?.(path) ?? { kind: "unknown" };
    }
    async load(_root: string, lang?: string) {
      return this.sets.get(lang ?? "") ?? new Set<string>();
    }
    async add(_root: string, lang: string | undefined, word: string) {
      this.sets.set(lang ?? "", (this.sets.get(lang ?? "") ?? new Set()).add(word));
      return "";
    }
    async addAll(_root: string, lang: string | undefined, words: string[]) {
      for (const w of words) await this.add(_root, lang, w);
      return ["", words.length];
    }
    invalidate() {}
  },
}));

import { jargonIn } from "../spell-wording.ts";
import type { ShownDocuments } from "./shown-documents.ts";
import { register } from "./spellcheck.ts";

const mkDoc = (name: string, version = 1, text = "bad ok") => ({
  lineAt: () => ({
    text,
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: text.length } },
  }),
  lineCount: 1,
  uri: { scheme: "file", toString: () => `file:///${name}` },
  version,
  positionAt: (n: number) => ({ line: 0, character: n }),
  offsetAt: (p: number | { character: number }) => (typeof p === "number" ? p : p.character),
  getText: (r?: { start: number | { character: number }; end: number | { character: number } }) => {
    const at = (p: number | { character: number }) => (typeof p === "number" ? p : p.character);
    return r ? text.slice(at(r.start), at(r.end)) : text;
  },
});
const fire = (name: string, e?: unknown) => {
  for (const l of h.listeners[name] ?? []) l(e);
};

function setup(
  verdict: (w: string) => unknown = () => ({ status: "misspelled" }),
  words: RoutedWord[] = [{ text: "bad", start: 0, end: 3, project: "/p" }],
  stems?: { suggestions: string[]; choices: unknown[] },
  wordsFor?: (doc: { uri: { toString(): string } }) => RoutedWord[],
) {
  const engineChanged: (() => void)[] = [];
  const asks = { check: 0 };
  const engine = {
    state: { kind: "idle" },
    check: async (w: string[]) => ({
      ...(asks.check++, {}),
      ok: true as const,
      value: w.map(verdict),
    }),
    suggest: async () =>
      stems
        ? {
            ok: true as const,
            value: {
              status: "suggestions",
              complete: true,
              suggestions: stems.suggestions.map((word) => ({ word, kind: "edit", edits: 1 })),
            },
          }
        : { ok: false as const, error: { code: "unsupported_op", message: "" } },
    stems: async (w: string[]) =>
      stems
        ? {
            ok: true as const,
            value: {
              results: w.map((word) => ({ word, choices: stems.choices })),
              complete: true,
            },
          }
        : { ok: false as const, error: { code: "unsupported_op", message: "" } },
    inventory: async () => ({
      ok: false as const,
      error: { code: "unsupported_op", message: "" },
    }),
  } as unknown as PanGlossEngine;
  const memento = new Map<string, unknown>();
  const ctx = {
    subscriptions: [] as { dispose(): void }[],
    workspaceState: {
      get: (k: string) => memento.get(k),
      update: (k: string, v: unknown) => void memento.set(k, v),
    },
  };
  const deps = {
    // No text editor shows any document: the whole of each is read, as for a document in a custom editor.
    shown: { textEditors: () => [] } satisfies Pick<ShownDocuments, "textEditors">,
    analysis: () =>
      ({
        isVernDocument: () => true,
        quietWords: async (doc: never) => (wordsFor ? wordsFor(doc) : words),
      }) as never,
    quietEngine: async () => (h.state.noEngine ? undefined : engine),
    hasProject: () => true,
    onEngineChange: (fn: () => void) => {
      engineChanged.push(fn);
      return { dispose: () => {} };
    },
    log: () => {},
    ...(stems
      ? {
          addedStems: {
            workspaceFolder: () => "/ws",
            nameOf: () => "g",
            indexOf: () => undefined,
            sourceOf: () => undefined,
            engineFor: async () => ({ ok: true as const, value: engine }),
          },
        }
      : {}),
  };
  const feature = register(ctx as never, deps);
  // The host starts the watchers once a project is chosen (#482); these tests have one.
  ctx.subscriptions.push(feature.watchLists());
  return { feature, engineChanged, asks };
}

describe("features/spellcheck lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const k of Object.keys(h.listeners)) delete h.listeners[k];
    h.state.docs = [];
    h.state.diagnostics.clear();
    h.state.config = { enabled: true, debounceMs: 500 };
    h.state.provider = undefined;
    h.state.commands.clear();
    h.state.root = undefined;
    h.state.compare = {};
  });
  afterEach(() => vi.useRealTimers());

  it("shows diagnostics for a document after the debounce and removes them on close", async () => {
    setup();
    const d = mkDoc("a.txt");
    fire("open", d);
    await vi.advanceTimersByTimeAsync(600);
    expect(h.state.diagnostics.get("file:///a.txt")).toHaveLength(1);
    fire("close", d);
    expect(h.state.diagnostics.has("file:///a.txt")).toBe(false);
  });

  it("removes diagnostics of a deleted file, a renamed-away file and a deleted folder, and drops a late result", async () => {
    const t = setup();
    const a = mkDoc("a.txt");
    const b = mkDoc("dir/b.txt");
    const c = mkDoc("c.txt");
    for (const d of [a, b, c]) fire("open", d);
    await vi.advanceTimersByTimeAsync(600);
    expect(h.state.diagnostics.size).toBe(3);
    fire("deleteFiles", { files: [a.uri] });
    fire("renameFiles", { files: [{ oldUri: c.uri }] });
    fire("watchDelete", { toString: () => "file:///dir" });
    expect(h.state.diagnostics.size).toBe(0);
    // A run still waiting out its debounce when the file is deleted never publishes.
    fire("change", {
      document: a,
      contentChanges: [{ rangeOffset: 0, rangeLength: 0, text: "x" }],
    });
    fire("watchDelete", a.uri);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.state.diagnostics.size).toBe(0);
    expect(t.feature.findings(a.uri as never)).toEqual([]);
  });

  it("a deleted document still listed by VS Code gets nothing back on a refresh", async () => {
    setup();
    const a = mkDoc("a.txt");
    h.state.docs = [a];
    fire("open", a);
    await vi.advanceTimersByTimeAsync(600);
    fire("deleteFiles", { files: [a.uri] });
    expect(h.state.diagnostics.size).toBe(0);
    h.state.config.severity = 1;
    fire("config", { affectsConfiguration: (k: string) => k === "vern.spell" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.state.diagnostics.size).toBe(0);
    // A closed document that is still listed is skipped too.
    const b = { ...mkDoc("b.txt"), isClosed: true };
    h.state.docs = [b];
    fire("config", { affectsConfiguration: (k: string) => k === "vern.spell" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.state.diagnostics.size).toBe(0);
  });

  it("a renamed folder clears the open documents under its old uri", async () => {
    setup();
    const b = mkDoc("dir/b.txt");
    fire("open", b);
    await vi.advanceTimersByTimeAsync(600);
    expect(h.state.diagnostics.size).toBe(1);
    fire("renameFiles", { files: [{ oldUri: { toString: () => "file:///dir" } }] });
    expect(h.state.diagnostics.size).toBe(0);
  });

  it("clears diagnostics when the feature is turned off, and restores them when turned on", async () => {
    setup();
    const d = mkDoc("a.txt");
    h.state.docs = [d];
    fire("open", d);
    await vi.advanceTimersByTimeAsync(600);
    h.state.config.enabled = false;
    fire("config", { affectsConfiguration: (k: string) => k === "vern.spell" });
    await vi.advanceTimersByTimeAsync(10);
    expect(h.state.diagnostics.has("file:///a.txt")).toBe(false);
    h.state.config.enabled = true;
    fire("config", { affectsConfiguration: (k: string) => k === "vern.spell" });
    await vi.advanceTimersByTimeAsync(10);
    expect(h.state.diagnostics.get("file:///a.txt")).toHaveLength(1);
  });

  it("rechecks open documents when the project or engine changes", async () => {
    const { engineChanged } = setup();
    const d = mkDoc("a.txt");
    h.state.docs = [d];
    expect(h.state.diagnostics.size).toBe(0);
    for (const fn of engineChanged) fn();
    await vi.advanceTimersByTimeAsync(10);
    expect(h.state.diagnostics.get("file:///a.txt")).toHaveLength(1);
  });
});

describe("features/spellcheck severity, ignore and fix-all", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const k of Object.keys(h.listeners)) delete h.listeners[k];
    h.state.docs = [];
    h.state.diagnostics.clear();
    h.state.config = { enabled: true, debounceMs: 500 };
    h.state.root = undefined;
  });
  afterEach(() => vi.useRealTimers());

  const shown = async (d: ReturnType<typeof mkDoc>) => {
    fire("open", d);
    await vi.advanceTimersByTimeAsync(600);
    return h.state.diagnostics.get(d.uri.toString()) as { severity: number; code: string }[];
  };

  it("shows Information by default and follows vern.spell.severity.<category>", async () => {
    setup();
    expect((await shown(mkDoc("a.txt")))[0]).toMatchObject({ severity: 2, code: "notRecognized" });
    setup();
    h.state.config["severity.notRecognized"] = "error";
    expect((await shown(mkDoc("b.txt")))[0]).toMatchObject({ severity: 0 });
    h.state.config["severity.notRecognized"] = "off";
    expect(await shown(mkDoc("c.txt"))).toEqual([]);
  });

  it("outlines the letters PanGloss names inside a word, in UTF-16 ranges, and clears them with the word", async () => {
    // Code point 1 of "k\u{1d41a}\u0436x" is the astral letter, so PanGloss's `at: 2` for the Cyrillic ж is unit 3.
    const word = "k\u{1d41a}\u0436x";
    const text = `ok ${word}`;
    setup(
      () => ({
        status: "incomplete",
        limits: ["invalid_shape"],
        foreignLetters: [{ at: 2, letter: "\u0436", script: "Cyrl" }],
      }),
      [{ text: word, start: 3, end: 3 + word.length, project: "/p" }],
    );
    const d = mkDoc("marks.txt", 1, text);
    h.state.editors = [{ document: d, setDecorations: (_t, r) => void h.state.painted.push(r) }];
    const diags = (await shown(d)) as unknown as { message: string }[];
    expect(diags).toHaveLength(1);
    expect(diags[0]?.message).toContain("\u0436 (Cyrillic)");
    const last = h.state.painted.at(-1) as {
      start: { character: number };
      end: { character: number };
    }[];
    expect(last.map((r) => [r.start.character, r.end.character])).toEqual([[6, 7]]);
    expect(text.slice(6, 7)).toBe("\u0436");
    h.state.editors = [];
  });

  it.each([
    ["Markdown", "ok k&#1078;x"],
    ["USFM", "ok k\\nd \u0436\\nd*x"],
  ])(
    "draws no outline where %s markup inside the word moves the raw text off PanGloss's letter",
    async (_n, text) => {
      // The decoded word is "k\u0436x"; the raw text is longer, so start + at would land on markup.
      const word = "k\u0436x";
      setup(
        () => ({
          status: "incomplete",
          limits: ["invalid_shape"],
          foreignLetters: [{ at: 1, letter: "\u0436", script: "Cyrl" }],
        }),
        [{ text: word, start: 3, end: text.length, project: "/p" }],
      );
      const d = mkDoc("markup.txt", 1, text);
      h.state.editors = [{ document: d, setDecorations: (_t, r) => void h.state.painted.push(r) }];
      h.state.painted.length = 0;
      expect(await shown(d)).toHaveLength(1);
      expect(h.state.painted.flat()).toEqual([]);
      h.state.editors = [];
    },
  );

  it("offers This word is fine in a workspace and fix-all for wrong-script words", async () => {
    const fix = {
      word: "kitabu",
      changes: [{ at: 3, from: "\u0430", to: "a", fromScript: "Cyrl", toScript: "Latn" }],
    };
    const text = "kit\u0430bu kit\u0430bu";
    setup(
      () => ({ status: "wrong-script", fix }),
      [
        { text: "kit\u0430bu", start: 0, end: 6, project: "/p" },
        { text: "kit\u0430bu", start: 7, end: 13, project: "/p" },
      ],
    );
    h.state.root = "/ws";
    const d = mkDoc("a.txt", 1, text);
    const diags = (await shown(d)) as never[];
    expect(diags).toHaveLength(2);
    const acts = (await h.state.provider?.provideCodeActions(
      d,
      undefined,
      { diagnostics: [diags[0]], only: undefined },
      { onCancellationRequested: () => {} },
    )) as {
      title: string;
      kind: string;
      command?: { command: string; arguments: unknown[] };
      edit?: { edits: [unknown, string][] };
    }[];
    const titles = acts.map((a) => a.title);
    expect(titles.flatMap(jargonIn)).toEqual([]);
    expect(titles[0]).toContain('Change to "kitabu"');
    expect(titles.some((t) => t.startsWith('This word is fine: stop marking "kit\u0430bu"'))).toBe(
      true,
    );
    const fine = acts.find((a) => a.command);
    expect(fine?.command?.command).toBe("vern.spell.addWord");
    expect(fine?.command?.arguments?.[2]).toBe("kit\u0430bu");
    const all = acts.find((a) => a.kind === "source.fixAll");
    expect(all?.title).toBe("Fix all wrong-script letters");
    expect(all?.edit?.edits.map((e) => e[1])).toEqual(["kitabu", "kitabu"]);
  });

  it.each([
    ["markdown emphasis", "pa**lab**ra", "palabra"],
    ["a USFM character marker", "pa\\+w lab\\+w*ra", "palabra"],
  ])("offers This word is fine for a word with %s inside it (#472)", async (_n, text, word) => {
    setup(undefined, [{ text: word, start: 0, end: text.length, project: "/p" }]);
    h.state.root = "/ws";
    const d = mkDoc("a.txt", 1, text);
    const diags = (await shown(d)) as never[];
    expect(diags).toHaveLength(1);
    const acts = (await h.state.provider?.provideCodeActions(
      d,
      undefined,
      { diagnostics: [diags[0]], only: undefined },
      { onCancellationRequested: () => {} },
    )) as {
      title: string;
      command?: { command: string; arguments: unknown[] };
      edit?: unknown;
      disabled?: { reason: string };
    }[];
    const fine = acts.find((a) => a.command?.command === "vern.spell.addWord");
    expect(fine?.command?.arguments?.[2]).toBe(word);
    // No replacement is offered, and the menu says why.
    expect(acts.some((a) => a.edit)).toBe(false);
    expect(acts.find((a) => a.disabled)?.title).toContain("markup");
  });

  it("orders the menu: Fix to (5), This word is fine, Add stem (3), Other, Edit added words", async () => {
    const noun = {
      id: `sig_${"a".repeat(64)}`,
      pos: { id: "n", label: "noun" },
      features: [],
      mpr: [],
      canonicalEncoding: "n",
      entryCount: 1,
    };
    const choices = ["s1", "s2", "s3", "s4"].map((stem) => ({
      stem,
      classes: [noun],
      parse: { morphs: [] },
    }));
    setup(undefined, undefined, { suggestions: ["a", "b", "c", "d", "e", "f"], choices });
    h.state.root = "/ws";
    const d = mkDoc("a.txt", 1, "bad");
    const diags = (await shown(d)) as never[];
    const acts = (await h.state.provider?.provideCodeActions(
      d,
      undefined,
      { diagnostics: diags, only: undefined },
      { onCancellationRequested: () => {} },
    )) as { title: string; command?: { command: string } }[];
    // Every title the provider builds, inline ones included, passes the jargon check (#279).
    expect(acts.map((a) => a.title).flatMap(jargonIn)).toEqual([]);
    const kinds = acts.map((a) =>
      a.title.startsWith("Change to")
        ? "fix"
        : a.title.includes("as a new word")
          ? "stem"
          : a.title.includes("with details")
            ? "other"
            : a.title.startsWith("This word is fine")
              ? "fine"
              : a.title.startsWith("Edit the words added")
                ? "edit"
                : a.title.startsWith("Show the grammar's reading")
                  ? "analysis"
                  : a.title,
    );
    // The choices were asked for 3 and the fake answered 4: still at most 3 shown.
    expect(kinds).toEqual([
      ...Array(5).fill("fix"),
      "fine",
      ...Array(3).fill("stem"),
      "other",
      "edit",
      "analysis",
    ]);
    expect(acts.at(-1)?.command).toEqual({
      command: "vern.showAnalysis",
      title: "Show analysis",
      arguments: [{ word: "bad", project: "/p" }],
    });
  });

  it("offers This word is fine without a workspace folder, and says what to do when it is chosen (#229)", async () => {
    setup();
    const d = mkDoc("a.txt", 1, "bad");
    const diags = (await shown(d)) as never[];
    const acts = (await h.state.provider?.provideCodeActions(
      d,
      undefined,
      { diagnostics: diags, only: undefined },
      { onCancellationRequested: () => {} },
    )) as { title: string; command?: { command: string; arguments: unknown[] } }[];
    const fine = acts.find((a) => a.command?.command === "vern.spell.addWord");
    expect(fine?.title).toBe('This word is fine: stop marking "bad" (needs a folder open)');
    h.state.warnings.length = 0;
    await (h.state.commands.get("vern.spell.addWord") as (...a: unknown[]) => Promise<void>)(
      d.uri,
      undefined,
      "bad",
    );
    expect(h.state.warnings).toEqual([
      {
        message: expect.stringContaining("Open the folder that holds it (File > Open Folder)"),
        buttons: ["Open Folder"],
      },
    ]);
    // Nothing was kept, so the squiggle stays.
    expect(h.state.diagnostics.get("file:///a.txt")).toHaveLength(1);
  });

  it("the Ignore word command removes the word's squiggles without a new check, and tells the Words view", async () => {
    const t = setup();
    const toldWords: string[] = [];
    t.feature.onIgnoreChanged((w) => toldWords.push(w));
    h.state.root = "/ws";
    const d = mkDoc("a.txt", 1, "bad");
    h.state.docs = [d];
    expect(await shown(d)).toHaveLength(1);
    await (h.state.commands.get("vern.spell.ignoreWord") as (...a: unknown[]) => Promise<void>)(
      d.uri,
      undefined,
      "bad",
    );
    await vi.advanceTimersByTimeAsync(10);
    expect(h.state.diagnostics.get("file:///a.txt")).toEqual([]);
    expect(toldWords).toEqual(["bad"]);
  });

  describe("a list file changing on disk is judged by its content (the watcher)", () => {
    const ignoreFile = (u: string) => ({ fsPath: u, toString: () => u });
    const open = async () => {
      h.state.compare = {};
      const t = setup();
      h.state.root = "/ws";
      const d = mkDoc("a.txt", 1, "bad");
      h.state.docs = [d];
      expect(await shown(d)).toHaveLength(1);
      return { t, d, checks: t.asks.check };
    };
    const ignore = (d: ReturnType<typeof mkDoc>) =>
      (h.state.commands.get("vern.spell.ignoreWord") as (...a: unknown[]) => Promise<void>)(
        d.uri,
        undefined,
        "bad",
      );

    it("Vern's own write (nothing new in the file) sends no check, and the word's squiggle is gone", async () => {
      const { t, d, checks } = await open();
      h.state.compare.ignore = () => ({ kind: "same" });
      await ignore(d);
      fire("watchChange", ignoreFile("/ws/.pangloss/ignore.default.txt"));
      fire("watchCreate", ignoreFile("/ws/.pangloss/ignore.default.txt"));
      await vi.advanceTimersByTimeAsync(2000);
      expect(t.asks.check).toBe(checks);
      expect(h.state.diagnostics.get("file:///a.txt")).toEqual([]);
    });

    it("an event that comes before the held words are updated is harmless", async () => {
      const { t, d, checks } = await open();
      h.state.compare.ignore = () => ({
        kind: "added",
        root: "/ws",
        lang: undefined,
        words: ["bad"],
      });
      fire("watchChange", ignoreFile("/ws/.pangloss/ignore.default.txt"));
      await vi.advanceTimersByTimeAsync(10);
      expect(h.state.diagnostics.get("file:///a.txt")).toEqual([]);
      await ignore(d);
      await vi.advanceTimersByTimeAsync(2000);
      expect(t.asks.check).toBe(checks);
      expect(h.state.diagnostics.get("file:///a.txt")).toEqual([]);
    });

    it("a hand edit that only added words drops their squiggles and sends no check", async () => {
      const { t, checks } = await open();
      h.state.compare.words = () => ({
        kind: "added",
        root: "/ws",
        lang: undefined,
        words: ["bad"],
      });
      fire("watchChange", ignoreFile("/ws/.pangloss/words.default.txt"));
      await vi.advanceTimersByTimeAsync(2000);
      expect(h.state.diagnostics.get("file:///a.txt")).toEqual([]);
      expect(t.asks.check).toBe(checks);
    });

    for (const answer of [{ kind: "removed" }, { kind: "unknown" }]) {
      it(`a ${answer.kind === "removed" ? "removed word or a deleted file" : "list never loaded"} rechecks the documents`, async () => {
        const { t, checks } = await open();
        h.state.compare.ignore = () => answer;
        fire("watchChange", ignoreFile("/ws/.pangloss/ignore.default.txt"));
        await vi.advanceTimersByTimeAsync(2000);
        expect(t.asks.check).toBeGreaterThan(checks);
      });
    }
  });

  it("offers one This word is fine, not an Ignore beside an Add to word list, and its command accepts the word", async () => {
    setup();
    h.state.root = "/ws";
    const d = mkDoc("a.txt", 1, "bad");
    h.state.docs = [d];
    const diags = (await shown(d)) as never[];
    const acts = (await h.state.provider?.provideCodeActions(
      d,
      undefined,
      { diagnostics: diags, only: undefined },
      { onCancellationRequested: () => {} },
    )) as { title: string; command?: { command: string; arguments: unknown[] } }[];
    const add = acts.find((a) => a.command?.command === "vern.spell.addWord");
    expect(add?.title).toBe(
      'This word is fine: stop marking "bad" (kept in /ws/.pangloss/words.default.txt)',
    );
    expect(acts.filter((a) => a.command?.command === "vern.spell.ignoreWord")).toEqual([]);
    await (h.state.commands.get("vern.spell.addWord") as (...a: unknown[]) => Promise<void>)(
      d.uri,
      undefined,
      "bad",
    );
    await vi.advanceTimersByTimeAsync(10);
    expect(h.state.diagnostics.get("file:///a.txt")).toEqual([]);
  });
});

// #283: what VS Code is given for big documents. The extension host keeps 1,000 diagnostics per file and stops a sync
// batch past 1,100 markers, so big documents share a budget; findings of an edited text are not republished or stepped to.
describe("features/spellcheck window for big documents (#283)", () => {
  const FINDINGS = 3000;
  const bigWords = (n: number): RoutedWord[] =>
    Array.from({ length: n }, (_, i) => ({
      text: "bad",
      start: i * 4,
      end: i * 4 + 3,
      project: "/p",
    }));
  const bigDoc = (name: string, n = FINDINGS) => mkDoc(name, 1, "bad ".repeat(n));
  const count = (d: { uri: { toString(): string } }) =>
    (h.state.diagnostics.get(d.uri.toString()) ?? []).length;
  const open = async (d: ReturnType<typeof mkDoc>) => {
    h.state.docs.push(d);
    fire("open", d);
    await vi.advanceTimersByTimeAsync(700);
  };
  const sizes = (name: string) => (name.startsWith("small") ? 300 : FINDINGS);

  beforeEach(() => {
    vi.useFakeTimers();
    for (const k of Object.keys(h.listeners)) delete h.listeners[k];
    h.state.docs = [];
    h.state.diagnostics.clear();
    h.state.config = { enabled: true, debounceMs: 500 };
    h.state.root = undefined;
    h.state.active = undefined;
    h.state.messages = [];
    h.state.noEngine = false;
  });
  afterEach(() => vi.useRealTimers());

  it("one big document gets the whole window of 900", async () => {
    setup(undefined, undefined, undefined, (d) => bigWords(sizes(d.uri.toString().slice(8))));
    const a = bigDoc("a.txt");
    await open(a);
    expect(count(a)).toBe(900);
  });

  it("every big document gets its own window of 900 (the host syncs one document per call), and a small one is whole", async () => {
    setup(undefined, undefined, undefined, (d) => bigWords(sizes(d.uri.toString().slice(8))));
    const a = bigDoc("a.txt");
    const b = bigDoc("b.txt");
    const small = bigDoc("small.txt", 300);
    await open(a);
    await open(b);
    await open(small);
    await open(bigDoc("c.txt"));
    expect(count(a)).toBe(900);
    expect(count(b)).toBe(900);
    expect(count(small)).toBe(300);
    // No set call ever gave the host 1,000 or more for one file (it keeps the first 1,000 by severity).
    expect(h.state.maxSet).toBeLessThan(1000);
  });

  it("an edit keeps the old window until the recheck lands, and Next/Previous say so", async () => {
    setup(undefined, undefined, undefined, (d) => bigWords(sizes(d.uri.toString().slice(8))));
    const a = bigDoc("a.txt");
    await open(a);
    const before = h.state.diagnostics.get("file:///a.txt");
    expect(before).toHaveLength(900);
    // The text changed (version 2) but the recheck has not landed: the findings' offsets are stale, so a scroll
    // republishes nothing.
    a.version = 2;
    fire("shown");
    await vi.advanceTimersByTimeAsync(300);
    const b = bigDoc("b.txt");
    await open(b);
    expect(h.state.diagnostics.get("file:///a.txt")).toBe(before);
    // Next and Previous do not step to shifted places.
    const sel = { start: 0, end: 0, active: 0 };
    h.state.active = { document: a, selection: sel, revealRange: () => {} };
    for (const cmd of ["vern.spell.nextMisspelling", "vern.spell.previousMisspelling"]) {
      const got = await (h.state.commands.get(cmd) as () => Promise<unknown>)();
      expect(got).toBeUndefined();
    }
    expect(h.state.messages.filter((m) => m.includes("checking the edited text"))).toHaveLength(2);
    // The recheck lands: normal again, the window follows the shared budget and Next steps.
    fire("change", {
      document: a,
      contentChanges: [{ rangeOffset: 0, rangeLength: 0, text: "x" }],
    });
    await vi.advanceTimersByTimeAsync(1500);
    expect(count(a)).toBe(900);
    expect(h.state.diagnostics.get("file:///a.txt")).not.toBe(before);
    const next = await (
      h.state.commands.get("vern.spell.nextMisspelling") as () => Promise<unknown>
    )();
    expect(next).toMatchObject({ start: 4 });
  });
  it("a run that ends with no result does not leave the window stuck on stale findings", async () => {
    // The text changes while the recheck runs, so its result is dropped (the newer text is the next run's), and
    // nothing asks for that next run: the old squiggles are for text that is gone.
    let editDuringRun: ReturnType<typeof mkDoc> | undefined;
    setup(undefined, undefined, undefined, (d) => {
      if (editDuringRun) editDuringRun.version += 1;
      return bigWords(sizes(d.uri.toString().slice(8)));
    });
    const a = bigDoc("a.txt");
    await open(a);
    expect(count(a)).toBe(900);
    editDuringRun = a;
    fire("change", {
      document: a,
      contentChanges: [{ rangeOffset: 0, rangeLength: 0, text: "x" }],
    });
    a.version += 1;
    await vi.advanceTimersByTimeAsync(1500);
    expect(h.state.diagnostics.has("file:///a.txt")).toBe(false);
    // The next change checks again and publishes a window that follows the view.
    editDuringRun = undefined;
    fire("change", {
      document: a,
      contentChanges: [{ rangeOffset: 0, rangeLength: 0, text: "y" }],
    });
    await vi.advanceTimersByTimeAsync(1500);
    expect(count(a)).toBe(900);
  });
});
