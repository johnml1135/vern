// What guide.ts hands the engine and how it carries a very large Guide's outline through typing and the query search (#468): the record's signal, so an edit or a close cancels the work.
// Runs the real `register` on a vscode that does nothing, and a fake document that tests edit.
import { FakeEngine, type Lexicon, noOmissions, type WorkspaceDeps } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Doc, OpenDocuments } from "../open-documents.ts";
import { register } from "./guide.ts";
import { analyseGuide } from "./guide-large.ts";
import type { GuideOutline } from "./guide-outline.ts";

// Everything in `vscode` is an inert object that can be called, constructed and read, except what the Guide's code
// branches on.
// The very large Guide's worker is a fake the test finishes by hand.
const worker = vi.hoisted(() => ({
  calls: [] as { signal: AbortSignal; seen: number; finish(outline: GuideOutline): void }[],
}));
vi.mock("./guide-large-client.ts", () => ({
  LargeGuideWorker: class {
    analyse(_key: string, text: string, project: never, signal: AbortSignal) {
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve(undefined));
        worker.calls.push({
          signal,
          // The Enters typed at the top of the text this read was made for.
          seen: /^\n*/.exec(text)?.[0].length ?? 0,
          finish: (outline) => resolve({ ...analyseGuide("# Heading\n", project), outline }),
        });
      });
    }
    dispose() {}
  },
}));

// The preview panel: what the Guide hands it, and a way to close it.
const panelFake = vi.hoisted(() => ({
  handlers: undefined as Record<string, (req: never) => Promise<unknown> | unknown> | undefined,
  close: undefined as (() => void) | undefined,
  commands: new Map<string, (...args: never[]) => unknown>(),
  active: undefined as { document: unknown } | undefined,
}));
vi.mock("../webview-panel.ts", () => ({
  openWebviewPanel: (
    _c: unknown,
    o: { handlers: typeof panelFake.handlers; onDispose: () => void },
  ) => {
    panelFake.handlers = o.handlers;
    panelFake.close = o.onDispose;
    return { reveal() {}, webview: { postMessage: async () => true }, dispose() {} };
  },
}));

// What guide.ts registers with the editor, by kind.
const registered = vi.hoisted(() => ({
  folding: undefined as
    | { provideFoldingRanges(doc: unknown): Promise<{ start: number }[]> }
    | undefined,
}));

vi.mock("vscode", () => {
  // A value that can be called, constructed, read and written, and always gives another such value.
  const make = (): unknown => {
    const own = new Map<string | symbol, unknown>();
    return new Proxy(class {}, {
      get: (_t, k) =>
        k === "then" ? undefined : own.has(k) ? own.get(k) : own.set(k, make()).get(k),
      set: (_t, k, v) => own.set(k, v) !== undefined,
      apply: () => make(),
      construct: () => make() as object,
    });
  };
  const inert = make();
  const names = [
    "Uri",
    "Range",
    "Position",
    "EventEmitter",
    "DiagnosticSeverity",
    "Diagnostic",
    "CodeActionKind",
    "CodeAction",
    "TreeItemCollapsibleState",
    "SymbolKind",
    "ViewColumn",
    "Disposable",
    "ConfigurationTarget",
    "TreeItem",
    "ProgressLocation",
    "ThemeIcon",
    "StatusBarAlignment",
    "FileType",
    "Hover",
    "DocumentSymbol",
    "WorkspaceEdit",
    "TextEditorRevealType",
    "TabInputText",
    "FoldingRange",
    "CodeLens",
    "MarkdownString",
    "commands",
    "window",
    "env",
    "extensions",
    "tabs",
  ];
  const mod: Record<string, unknown> = {
    workspace: new Proxy({}, { get: (_t, k) => (k === "textDocuments" ? [] : inert) }),
  };
  for (const n of names) mod[n] = inert;
  mod.commands = new Proxy(
    {
      registerCommand: (id: string, fn: (...args: never[]) => unknown) => {
        panelFake.commands.set(id, fn);
        return inert;
      },
    },
    { get: (t, k) => (k in t ? t[k as keyof typeof t] : inert) },
  );
  mod.window = new Proxy(
    {},
    { get: (_t, k) => (k === "activeTextEditor" ? panelFake.active : inert) },
  );
  mod.FoldingRange = class {
    start: number;
    end: number;
    constructor(start: number, end: number) {
      this.start = start;
      this.end = end;
    }
  };
  mod.languages = new Proxy(
    {
      registerFoldingRangeProvider: (_l: string, p: never) => {
        registered.folding = p;
        return inert;
      },
    },
    { get: (t, k) => (k in t ? t[k as keyof typeof t] : inert) },
  );
  return mod;
});

class FakeTextDocument {
  version = 1;
  isClosed = false;
  languageId = "fwmd";
  text: string;
  readonly uri: { scheme: string; path: string; fsPath: string; toString(): string };
  constructor(path: string, text: string) {
    this.text = text;
    this.uri = { scheme: "file", path, fsPath: path, toString: () => `file://${path}` };
  }
  get lineCount() {
    return this.text.split("\n").length;
  }
  getText() {
    return this.text;
  }
  edit(text: string) {
    this.text = text;
    this.version++;
  }
}

const P = "/cache/ind.fwdata";
const GLOSS = "```{.gloss}\n\\tx  membaca\n\\mb  mem-baca\n\\ge  AV-read\n```\n";
const QUERY = "```motif-query\nid: q\nrun: motif query words --where 'morph(entry:E1)'\n```\n";
const guideText = (blocks: string) =>
  `---\nfwmd: 1\nanalysis: "en"\nvernacular: "id"\n---\n\n${blocks}\n`;

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** The Guide registered on a fake editor, an engine that records the signal of every call, and a document shown in a tab. */
function world(text: string) {
  worker.calls.length = 0;
  const docs = new OpenDocuments<never>({ log: (l) => console.log("LOG", l) });
  const analyzeSignals: (AbortSignal | undefined)[] = [];
  const screenSignals: (AbortSignal | undefined)[] = [];
  const engine = new FakeEngine({ analyses: {}, known: ["bamoso"] });
  const analyze = engine.analyze.bind(engine);
  engine.analyze = (word, options) => {
    analyzeSignals.push(options?.signal);
    return analyze(word, options);
  };
  const screen = engine.screen.bind(engine);
  engine.screen = ((...args: Parameters<typeof screen>) => {
    screenSignals.push((args[2] as { signal?: AbortSignal } | undefined)?.signal);
    return screen(...args);
  }) as typeof engine.screen;
  const lexicon: Lexicon = {
    msasByGloss: () => [],
    stemMsasByCategory: () => [],
    classToken: () => undefined,
    entryOfForm: () => undefined,
  };
  const search: WorkspaceDeps = { engine, lexicon };
  const doc = new FakeTextDocument("/w/a.fw.md", text);
  const api = register(
    { extensionPath: "/ext", subscriptions: [] } as never,
    {
      shown: {
        isShown: () => true,
        documents: () => [doc],
        onDidChangeShown: () => ({ dispose() {} }),
        onDidChangeEditors: () => ({ dispose() {} }),
      } as never,
      docs: docs as never,
      log: () => {},
      index: () => undefined,
      projectPath: () => undefined,
      grammars: () => ({
        catalog: [{ project: P, vernacular: ["id"] }],
        defaultProject: P,
        loadedEngine: () => engine,
        indexOf: () => undefined,
      }),
      queries: () => ({
        catalog: [{ project: P, vernacular: ["id"] }],
        defaultProject: P,
        loadedDeps: () => search,
        corpus: async () => ({
          files: [{ path: "c.txt", text: "bamoso kitabu" }],
          omitted: noOmissions(),
          sources: () => ({ default: "id" }),
        }),
      }),
      startEngine: async () => true,
      onEngineReady: () => ({ dispose() {} }),
      onProjectChanged: () => ({ dispose() {} }),
    } as never,
  );
  docs.open(doc as never);
  const rec = () => docs.get(doc.uri.toString()) as Doc<never>;
  return { docs, doc, api, rec, engine, analyzeSignals, screenSignals };
}

describe("guide.ts passes the record's signal (#468)", () => {
  it("to the engine calls of the example checks: it is the record's signal, and an edit aborts it", async () => {
    const w = world(guideText(GLOSS));
    const first = w.rec().signal;
    await flush();
    expect(w.analyzeSignals.length).toBeGreaterThan(0);
    // Not "some signal": the one the record aborts on an edit and on close.
    expect(w.analyzeSignals.every((s) => s === first)).toBe(true);
    w.doc.edit(guideText(`${GLOSS}\nmore`));
    w.docs.change(w.doc as never);
    expect(first.aborted).toBe(true);
    expect(w.analyzeSignals[0]?.aborted).toBe(true);
  });

  it("to the query search: a search in flight stops when the document is edited", async () => {
    const w = world(guideText(QUERY));
    await w.engine.loadProject(P);
    const asked = w.api.queryResults(w.doc as never);
    await flush();
    expect(w.screenSignals.length).toBeGreaterThan(0);
    const run = w.screenSignals[0] as AbortSignal;
    expect(run.aborted).toBe(false);
    w.doc.edit(guideText(`${QUERY}\n`));
    w.docs.change(w.doc as never);
    // Held only by the document's scope: the edit ends the run.
    expect(run.aborted).toBe(true);
    await asked;
  });
});

describe("the preview's reads stop with its scope (#468, through register)", () => {
  /** Opens the preview on the Guide, has the view render it, and asks `guide.queries` for the revision it rendered. */
  async function ask(w: ReturnType<typeof world>) {
    panelFake.active = { document: w.doc };
    panelFake.commands.get("vern.guide.openPreview")?.();
    const handlers = panelFake.handlers as NonNullable<typeof panelFake.handlers>;
    await w.engine.loadProject(P);
    await handlers["guide.current"]?.(undefined as never);
    const before = w.screenSignals.length;
    const reply = handlers["guide.queries"]?.({
      revision: w.doc.version,
      uri: w.doc.uri.toString(),
    } as never);
    await flush();
    expect(w.screenSignals.length).toBeGreaterThan(before);
    return { run: w.screenSignals[before] as AbortSignal, reply };
  }

  it("an edit of the previewed document aborts the run", async () => {
    const w = world(guideText(QUERY));
    const { run, reply } = await ask(w);
    expect(run.aborted).toBe(false);
    w.doc.edit(guideText(`${QUERY}\n`));
    w.docs.change(w.doc as never);
    expect(run.aborted).toBe(true);
    await reply;
  });

  it("closing the panel aborts the run", async () => {
    const w = world(guideText(QUERY));
    const { run, reply } = await ask(w);
    expect(run.aborted).toBe(false);
    (panelFake.close as () => void)();
    expect(run.aborted).toBe(true);
    await reply;
  });
});

describe("a very large Guide's outline moves with typing (#468)", () => {
  const BIG = "line\n".repeat(50_000);
  const at = (line: number) => ({ line, character: 0 });
  const enter = { start: at(0), end: at(0), text: "\n", offset: 0, length: 0 };
  const outlineAt = (line: number): GuideOutline => ({
    symbols: [],
    folds: [{ start: line, end: line + 5 }],
  });

  /** Types Enter at the top once a second for `seconds`, so no pause ever reaches the read's quiet time. */
  async function type(w: ReturnType<typeof world>, seconds: number) {
    for (let i = 0; i < seconds; i++) {
      w.doc.edit(`\n${w.doc.text}`);
      w.docs.change(w.doc as never, [enter]);
      await vi.advanceTimersByTimeAsync(1000);
    }
  }

  /**
   * The read made on the maximum wait finishes after more typing, and its caller was answered long ago. Then the person
   * asks for the folds: they are the read's, carried to the text as it is now.
   */
  async function foldsAfterLateRead() {
    const w = world(BIG);
    await flush();
    await type(w, 11);
    const forced = worker.calls.at(-1) as (typeof worker.calls)[number];
    await type(w, 2);
    expect(forced.signal.aborted).toBe(false);
    forced.finish(outlineAt(100));
    await flush();
    const asked = (
      registered.folding as NonNullable<typeof registered.folding>
    ).provideFoldingRanges(w.doc);
    // The next key answers the ask (no read of the version it was asked for can finish while typing goes on).
    await type(w, 1);
    const typedSince = w.doc.text.length - BIG.length - forced.seen;
    return { starts: (await asked).map((f) => f.start), typedSince };
  }

  it("a read made for an older version is carried through the edits made since", async () => {
    const { starts, typedSince } = await foldsAfterLateRead();
    expect(typedSince).toBeGreaterThan(0);
    expect(starts).toEqual([100 + typedSince]);
  });
});
