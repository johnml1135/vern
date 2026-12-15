// What guide.ts hands the engine and the query search (#468): the record's signal, so an edit or a close cancels the work.
// Runs the real `register` on a vscode that does nothing, and a fake document that tests edit.
import { FakeEngine, type Lexicon, noOmissions, type WorkspaceDeps } from "@vern/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Doc, OpenDocuments } from "../open-documents.ts";
import { register } from "./guide.ts";

// Everything in `vscode` is an inert object that can be called, constructed and read, except what the Guide's code
// branches on.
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
    "languages",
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
  const docs = new OpenDocuments<never>({ log: () => {} });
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
