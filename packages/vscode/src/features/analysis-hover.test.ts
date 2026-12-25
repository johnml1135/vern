import { type AnalyzeOptions, FakeEngine, type WordAnalysis } from "@vern/engine";
import { describe, expect, it, vi } from "vitest";
import { OpenDocuments } from "../open-documents.ts";
import { textSourceOf } from "../open-documents-adapter.ts";
import { ProjectRegistry } from "../project-registry.ts";

// Only what the hover provider touches is real: the feature's own code, its controller, OpenDocuments and the fake engine.
const h = vi.hoisted(() => ({ providers: [] as { provideHover: (...a: never[]) => unknown }[] }));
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
  class MarkdownString {
    supportHtml = false;
    isTrusted: unknown;
    value: string;
    constructor(value: string) {
      this.value = value;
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
  const none = () => ({ dispose() {} });
  return {
    Position,
    Range,
    MarkdownString,
    Hover,
    EventEmitter: class {
      event = () => ({ dispose() {} });
      fire() {}
      dispose() {}
    },
    ViewColumn: { Beside: 2 },
    languages: {
      match: () => 1,
      registerHoverProvider: (_s: unknown, p: { provideHover: (...a: never[]) => unknown }) => {
        h.providers.push(p);
        return none();
      },
    },
    commands: { registerCommand: none, executeCommand: async () => undefined },
    window: {
      onDidChangeTextEditorSelection: none,
      onDidChangeActiveTextEditor: none,
      showErrorMessage: async () => undefined,
      showInformationMessage: async () => undefined,
      showWarningMessage: async () => undefined,
    },
    workspace: {
      getConfiguration: () => ({
        get: () => [{ language: "plaintext" }, { language: "markdown" }],
      }),
      onDidCloseTextDocument: none,
      onDidChangeConfiguration: none,
    },
    env: { clipboard: { writeText: async () => undefined } },
  };
});

import * as vscode from "vscode";
import { headwordsFromEngine, register } from "./analysis.ts";
import { Editors } from "./editors.ts";

const full = (word: string): WordAnalysis => ({
  word,
  detail: "full",
  status: "ok",
  analyses: [{ id: "a", index: 0, surface: word, morphs: [], guessed: false }],
  capped: false,
  guessed: false,
  workSteps: 0,
  elapsedMs: 0,
});

class MockTextDocument {
  version = 1;
  languageId: string;
  readonly uri: { toString(): string; fsPath: string };
  text: string;
  readonly getTextCalls: (vscode.Range | undefined)[] = [];

  constructor(path: string, text: string, languageId = "markdown") {
    this.text = text;
    this.languageId = languageId;
    this.uri = { toString: () => `file://${path}`, fsPath: path };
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

async function setupHover(
  opts: { words?: string[]; ensureEngine?: () => Promise<FakeEngine>; withOpenDocs?: boolean } = {},
) {
  h.providers.length = 0;
  const known = opts.words ?? ["word", "alpha", "beta", "gamma"];
  const analyses = Object.fromEntries(known.map((w) => [w, full(w)]));
  const engine = new FakeEngine({ analyses, known });
  await engine.loadProject("/c");
  const open = { project: { cachedPath: "/c" } as unknown, index: {} as unknown };
  const index = { ws: () => [], entry: () => undefined };
  const openDocs = new OpenDocuments<vscode.TextDocument>({ log: () => {}, source: textSourceOf });
  void opts.withOpenDocs;
  const feature = register(
    { subscriptions: [], extensionPath: "/nonexistent" } as never,
    {
      ensureEngine: opts.ensureEngine ?? (async () => engine),
      quietEngine: async () => engine,
      session: open as never,
      languages: { sourcesResolver: async () => undefined } as never,
      routing: async () => ({
        catalog: [{ project: "/c", vernacular: ["x"] }],
        defaultProject: "/c",
      }),
      grammar: () => ({ name: "p", index }) as never,
      editors: new Editors(),
      log: () => {},
      rpcCalls: [],
      openDocs,
    } as never,
  );
  const provider = h.providers.at(-1);
  if (!provider) throw new Error("expected hover provider");
  return { provider, feature, openDocs, engine, open };
}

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

async function hoverAnswered(closeMeanwhile: boolean): Promise<unknown> {
  let release: () => void = () => {};
  let started: () => void = () => {};
  const lookupStarted = new Promise<void>((r) => (started = r));
  const gate = new Promise<void>((r) => (release = r));
  const base = new FakeEngine({ analyses: { word: full("word") }, known: ["word"] });
  await base.loadProject("/c");
  const { provider, open } = await setupHover({
    ensureEngine: async () => {
      started(); // the lookup is under way: the project is still open here
      await gate; // and is held until the test says
      return base;
    },
  });
  const doc = new MockTextDocument("/a.txt", "word", "plaintext");
  const { token } = makeToken();
  const pending = provider.provideHover(
    doc as never,
    new vscode.Position(0, 1) as never,
    token as never,
  );
  await lookupStarted;
  // The project is closed while the lookup is still being answered.
  if (closeMeanwhile) {
    open.project = undefined;
    open.index = undefined;
  }
  release();
  return await pending;
}

describe("the hover after the project is closed (#494)", () => {
  it("draws the hover when the project stays open (so the next test can fail)", async () => {
    expect(await hoverAnswered(false)).toBeDefined();
  });

  it("draws nothing when the answer arrives after the close", async () => {
    expect(await hoverAnswered(true)).toBeUndefined();
  });
});

describe("hover block reading via OpenDocuments (Step 2)", () => {
  const touchesLine = (calls: (vscode.Range | undefined)[], line: number) =>
    calls.some((r) => r !== undefined && r.start.line <= line && r.end.line >= line);

  it("reads via Range (never bare doc.getText()) and reuses cached BlockOutline on repeated hovers", async () => {
    const { provider, openDocs } = await setupHover({ withOpenDocs: true });
    if (!openDocs) throw new Error("expected openDocs");
    // Put a middle block past line 200 so neither headForFormat (<=200 lines) nor reading block 2 touches it.
    const filler = Array.from({ length: 205 }, () => "").join("\n");
    const doc = new MockTextDocument(
      "/multi.md",
      `alpha\n\n${filler}\n\nbeta\n\ngamma`,
      "markdown",
    );
    openDocs.open(doc as never);
    const rec = openDocs.of(doc as never);
    if (!rec) throw new Error("expected record");
    const outlineSpy = vi.spyOn(rec, "outline");
    const { token, dispose } = makeToken();

    const gammaLine = doc.lineCount - 1;
    const betaLine = gammaLine - 2;
    const h1 = await provider.provideHover(
      doc as never,
      new vscode.Position(0, 2) as never,
      token as never,
    );
    expect(h1).toBeDefined();
    expect(doc.getTextCalls.length).toBeGreaterThan(0);
    expect(doc.getTextCalls.every((r) => r instanceof vscode.Range)).toBe(true);
    expect(touchesLine(doc.getTextCalls, betaLine)).toBe(true);
    expect(dispose).toHaveBeenCalledTimes(1);
    const firstOutline = await outlineSpy.mock.results[0]?.value;

    // Second hover on another block of the same version: cached outline is reused without re-scanning beta.
    doc.getTextCalls.length = 0;
    const h2 = await provider.provideHover(
      doc as never,
      new vscode.Position(gammaLine, 2) as never,
      token as never,
    );
    expect(h2).toBeDefined();
    expect(doc.getTextCalls.every((r) => r instanceof vscode.Range)).toBe(true);
    expect(touchesLine(doc.getTextCalls, betaLine)).toBe(false);
    expect(touchesLine(doc.getTextCalls, gammaLine)).toBe(true);
    const secondOutline = await outlineSpy.mock.results[1]?.value;
    expect(secondOutline).toBe(firstOutline);
  });

  it("returns undefined cleanly for an empty document (indexAt = -1)", async () => {
    const { provider, openDocs } = await setupHover({ withOpenDocs: true });
    const doc = new MockTextDocument("/empty.md", "", "markdown");
    openDocs?.open(doc as never);
    const { token } = makeToken();

    const res = await provider.provideHover(
      doc as never,
      new vscode.Position(0, 0) as never,
      token as never,
    );
    expect(res).toBeUndefined();
    expect(doc.getTextCalls.every((r) => r instanceof vscode.Range)).toBe(true);
  });

  it("returns undefined for an oversize block (>100 KB line) without throwing or calling checkAnyway", async () => {
    let analyzeCalls = 0;
    const base = new FakeEngine({ analyses: {}, known: [] });
    await base.loadProject("/c");
    const origAnalyze = base.analyze.bind(base);
    base.analyze = async (...args) => {
      analyzeCalls++;
      return origAnalyze(...args);
    };
    const { provider, openDocs } = await setupHover({
      withOpenDocs: true,
      ensureEngine: async () => base,
    });
    const huge = "a".repeat(100_050);
    const doc = new MockTextDocument("/huge.txt", huge, "plaintext");
    openDocs?.open(doc as never);
    const { token } = makeToken();

    const res = await provider.provideHover(
      doc as never,
      new vscode.Position(0, 10) as never,
      token as never,
    );
    expect(res).toBeUndefined();
    expect(analyzeCalls).toBe(0);
    expect(doc.getTextCalls.every((r) => r instanceof vscode.Range)).toBe(true);
  });

  it("forwards AbortSignal to controller.lookup and disposes token.onCancellationRequested listener", async () => {
    let capturedSignal: AbortSignal | undefined;
    let releaseLookup: () => void = () => {};
    let startedLookup: () => void = () => {};
    const lookupStarted = new Promise<void>((r) => (startedLookup = r));
    const lookupGate = new Promise<void>((r) => (releaseLookup = r));

    const base = new FakeEngine({ analyses: { word: full("word") }, known: ["word"] });
    await base.loadProject("/c");
    const origAnalyze = base.analyze.bind(base);
    base.analyze = async (word: string, opts?: AnalyzeOptions) => {
      capturedSignal = opts?.signal;
      startedLookup();
      await lookupGate;
      return origAnalyze(word, opts);
    };

    const { provider, openDocs } = await setupHover({
      withOpenDocs: true,
      ensureEngine: async () => base,
    });
    const doc = new MockTextDocument("/cancel.md", "word", "markdown");
    openDocs?.open(doc as never);
    const { token, dispose } = makeToken();

    const pending = provider.provideHover(
      doc as never,
      new vscode.Position(0, 1) as never,
      token as never,
    );
    await lookupStarted;
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    token.cancel();
    expect(capturedSignal?.aborted).toBe(true);
    releaseLookup();
    expect(await pending).toBeUndefined();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("returns undefined when the document is edited mid-hover (version bump)", async () => {
    let releaseLookup: () => void = () => {};
    let startedLookup: () => void = () => {};
    const lookupStarted = new Promise<void>((r) => (startedLookup = r));
    const lookupGate = new Promise<void>((r) => (releaseLookup = r));

    const base = new FakeEngine({ analyses: { word: full("word") }, known: ["word"] });
    await base.loadProject("/c");
    const origAnalyze = base.analyze.bind(base);
    base.analyze = async (word: string, opts?: AnalyzeOptions) => {
      startedLookup();
      await lookupGate;
      return origAnalyze(word, opts);
    };

    const { provider, openDocs } = await setupHover({
      withOpenDocs: true,
      ensureEngine: async () => base,
    });
    const doc = new MockTextDocument("/edit.md", "word", "markdown");
    openDocs?.open(doc as never);
    const { token } = makeToken();

    const pending = provider.provideHover(
      doc as never,
      new vscode.Position(0, 1) as never,
      token as never,
    );
    await lookupStarted;

    doc.text = "edited";
    doc.version = 2;
    openDocs?.change(doc as never, []);
    releaseLookup();

    expect(await pending).toBeUndefined();
  });

  it("ProjectRegistry.invalidate clears cached outlines so the next hover re-scans", async () => {
    const { provider, feature, openDocs } = await setupHover({ withOpenDocs: true });
    if (!openDocs) throw new Error("expected openDocs");
    const filler = Array.from({ length: 205 }, () => "").join("\n");
    const doc = new MockTextDocument(
      "/reload.md",
      `alpha\n\n${filler}\n\nbeta\n\ngamma`,
      "markdown",
    );
    openDocs.open(doc as never);
    const rec = openDocs.of(doc as never);
    if (!rec) throw new Error("expected record");
    const outlineSpy = vi.spyOn(rec, "outline");
    const { token } = makeToken();

    await provider.provideHover(doc as never, new vscode.Position(0, 2) as never, token as never);
    const before = await outlineSpy.mock.results[0]?.value;

    // Clear via ProjectRegistry.invalidate (runs on project reload).
    const registry = new ProjectRegistry({
      primary: {
        project: undefined,
        index: undefined,
        change: { kind: "current" },
        open: async () => true,
        close: () => {},
        tryReload: async () => "nothing-open",
      },
      extras: {
        open: async () => {
          throw new Error("unused");
        },
        reindex: async () => {
          throw new Error("unused");
        },
      },
      engine: { release: async () => {}, stop: async () => {}, resume: () => {} },
      workspaceInputs: { clearProject: () => {}, clearAll: () => {} },
      state: {
        isChosen: () => true,
        isClosed: () => false,
        listed: () => [],
        configuredRaw: () => [],
        rememberOpen: async () => {},
        rememberClosed: async () => {},
      },
    });
    registry.onInvalidate(() => {
      feature.invalidate();
      openDocs.invalidate();
    });
    await registry.invalidate("/c");

    doc.getTextCalls.length = 0;
    const gammaLine = doc.lineCount - 1;
    const betaLine = gammaLine - 2;
    const after = await provider.provideHover(
      doc as never,
      new vscode.Position(gammaLine, 2) as never,
      token as never,
    );
    expect(after).toBeDefined();
    const rescanned = await outlineSpy.mock.results[1]?.value;
    expect(rescanned).not.toBe(before);
    // Because the outline was cleared, hovering at gammaLine re-scans betaLine.
    expect(touchesLine(doc.getTextCalls, betaLine)).toBe(true);
  });
});

describe("the documents Vern reads as vernacular (vern#565)", () => {
  it("leaves out Vern's own files under .pangloss, whatever the selector says", async () => {
    const { feature } = await setupHover();
    const is = (path: string) =>
      feature.isVernDocument(new MockTextDocument(path, "word", "plaintext") as never);
    expect(is("/ws/texts/a.txt")).toBe(true);
    expect(is("/ws/.pangloss/notes.txt")).toBe(false);
  });
});

describe("headwordsFromEngine (PanGloss #1751)", () => {
  const ws = [
    { id: "ta", kind: "vern" as const, rtl: false, isDefault: true, ldml: "project" as const },
    { id: "en", kind: "analysis" as const, rtl: false, isDefault: true, ldml: "project" as const },
  ];
  const withMorphs = (entryIds: (string | undefined)[]): WordAnalysis => ({
    word: "சென்றான்",
    detail: "full",
    status: "ok",
    analyses: [
      {
        id: "a1",
        index: 0,
        surface: "சென்றான்",
        guessed: false,
        morphs: entryIds.map((entryId) => ({
          form: "x",
          formWs: "ta",
          headword: "x",
          gloss: "",
          glossWs: "en",
          kind: "stem" as const,
          guessed: false,
          entryId: entryId ?? "",
          formId: "",
          msaId: "",
        })),
      },
    ],
    capped: false,
    guessed: false,
    workSteps: 0,
    elapsedMs: 0,
  });

  it("batches unique entryIds in a single lexiconEntry call and matches returned IDs case-insensitively", async () => {
    const lexiconEntry = vi.fn(async () => ({
      ok: true as const,
      value: {
        entries: [
          {
            id: "E1",
            headword: { ta: "செல்" },
            lexemeForm: { ta: "செல்" },
            morphType: {},
            allomorphs: [],
            msas: [],
            senses: [],
          },
          {
            id: "e2",
            headword: { ta: "-ஆன்" },
            lexemeForm: { ta: "ஆன்" },
            morphType: {},
            allomorphs: [],
            msas: [],
            senses: [],
          },
        ],
      },
    }));
    const indexEntry = vi.fn(() => {
      throw new Error("should not touch ProjectIndex when lexiconEntry succeeds");
    });
    const engine = {
      state: { kind: "ready" as const, project: "/p", loadMs: 0, capabilities: ["lexiconEntry"] },
      lexiconEntry,
    };

    const heads = await headwordsFromEngine(engine, withMorphs(["e1", "E1", "E2", undefined]), ws, {
      entry: indexEntry,
    });

    expect(lexiconEntry).toHaveBeenCalledTimes(1);
    expect(lexiconEntry).toHaveBeenCalledWith({ entryIds: ["e1", "E2"] });
    expect(heads).toEqual({ e1: "செல்", E1: "செல்", E2: "-ஆன்" });
    expect(indexEntry).not.toHaveBeenCalled();
  });

  it("skips lexiconEntry when no morph has an entryId, and falls back to index when engine is idle or fails", async () => {
    const lexiconEntry = vi.fn(async () => ({
      ok: false as const,
      error: { code: "bad_reply", message: "boom" },
    }));
    const indexEntry = vi.fn((id: string) =>
      id === "e1"
        ? {
            id: "e1",
            headword: { ta: "செல்" },
            lexemeForm: { ta: "செல்" },
            morphType: {},
            allomorphs: [],
            senses: [],
            entryRefs: [],
          }
        : undefined,
    );

    // No entryIds -> zero engine calls
    expect(await headwordsFromEngine({ lexiconEntry }, withMorphs([undefined]), ws)).toEqual({});
    expect(lexiconEntry).not.toHaveBeenCalled();

    // Idle engine -> falls back to index without calling lexiconEntry
    expect(
      await headwordsFromEngine({ state: { kind: "idle" }, lexiconEntry }, withMorphs(["e1"]), ws, {
        entry: indexEntry,
      }),
    ).toEqual({ e1: "செல்" });
    expect(lexiconEntry).not.toHaveBeenCalled();

    // Failing lexiconEntry -> falls back to index
    const readyFail = {
      state: { kind: "ready" as const, project: "/p", loadMs: 0, capabilities: ["lexiconEntry"] },
      lexiconEntry,
    };
    expect(
      await headwordsFromEngine(readyFail, withMorphs(["e1"]), ws, { entry: indexEntry }),
    ).toEqual({ e1: "செல்" });
    expect(lexiconEntry).toHaveBeenCalledTimes(1);

    // Aborted signal -> returns {} without falling back to ProjectIndex.entry
    const ac = new AbortController();
    ac.abort();
    indexEntry.mockClear();
    lexiconEntry.mockClear();
    expect(
      await headwordsFromEngine(
        readyFail,
        withMorphs(["e1"]),
        ws,
        { entry: indexEntry },
        ac.signal,
      ),
    ).toEqual({});
    expect(indexEntry).not.toHaveBeenCalled();
  });
});
