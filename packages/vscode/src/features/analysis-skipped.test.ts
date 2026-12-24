import { join } from "node:path";
import { FakeEngine, languageSourcesFor, type WordAnalysis } from "@vern/engine";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  commands: new Map<string, (...args: unknown[]) => unknown>(),
  infoMessages: [] as string[],
  panels: [] as {
    webview: {
      html: string;
      cspSource: string;
      asWebviewUri: (u: { toString(): string }) => { toString(): string };
      postMessage: ReturnType<typeof vi.fn>;
      onDidReceiveMessage: (cb: (m: unknown) => void) => { dispose(): void };
      receive: (m: unknown) => void;
    };
    onDidDispose: (cb: () => void) => { dispose(): void };
    reveal: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn<() => void>>;
    posted: unknown[];
    clientListeners: Set<(m: unknown) => void>;
  }[],
}));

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
  const none = () => ({ dispose() {} });
  return {
    Position,
    Range,
    Uri: {
      file: (p: string) => ({ fsPath: p, toString: () => `file://${p}` }),
      joinPath: (...parts: unknown[]) => {
        const base = (parts[0] as { fsPath?: string })?.fsPath ?? "";
        const rest = parts.slice(1).map(String);
        return { fsPath: join(base, ...rest), toString: () => `file://${join(base, ...rest)}` };
      },
    },
    EventEmitter: class {
      event = () => none();
      fire() {}
      dispose() {}
    },
    ViewColumn: { Beside: 2 },
    languages: {
      match: () => 1,
      registerHoverProvider: none,
    },
    commands: {
      registerCommand: (id: string, cb: (...args: unknown[]) => unknown) => {
        h.commands.set(id, cb);
        return none();
      },
      executeCommand: async () => undefined,
    },
    window: {
      onDidChangeTextEditorSelection: none,
      onDidChangeActiveTextEditor: none,
      showErrorMessage: async () => undefined,
      showInformationMessage: async (m: string) => {
        h.infoMessages.push(m);
        return undefined;
      },
      showWarningMessage: async () => undefined,
      createWebviewPanel: () => {
        const clientListeners = new Set<(m: unknown) => void>();
        const posted: unknown[] = [];
        let onMessage: ((m: unknown) => void) | undefined;
        let onDispose: (() => void) | undefined;
        const postMessage = vi.fn((m: unknown) => {
          posted.push(m);
          for (const cb of clientListeners) cb(m);
          return Promise.resolve(true);
        });
        const panel = {
          webview: {
            html: "",
            cspSource: "vscode-webview:",
            asWebviewUri: (u: { toString(): string }) => u,
            postMessage,
            onDidReceiveMessage: (cb: (m: unknown) => void) => {
              onMessage = cb;
              return none();
            },
            receive: (m: unknown) => onMessage?.(m),
          },
          onDidDispose: (cb: () => void) => {
            onDispose = cb;
            return none();
          },
          reveal: vi.fn(),
          dispose: vi.fn(() => onDispose?.()),
          posted,
          clientListeners,
        };
        h.panels.push(panel);
        return panel;
      },
    },
    workspace: {
      getConfiguration: () => ({
        get: () => [{ language: "markdown" }, { language: "plaintext" }],
      }),
      onDidCloseTextDocument: none,
      onDidChangeConfiguration: none,
    },
    env: { clipboard: { writeText: async () => undefined } },
  };
});

import * as vscode from "vscode";
import { OpenDocuments } from "../open-documents.ts";
import { textSourceOf } from "../open-documents-adapter.ts";
import { register } from "./analysis.ts";
import type { Editors } from "./editors.ts";

class MockTextDocument {
  version = 1;
  readonly languageId: string;
  readonly uri: { toString(): string; fsPath: string };
  readonly text: string;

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

  offsetAt(pos: vscode.Position): number {
    const starts = this.lineStarts();
    return (starts[pos.line] ?? this.text.length) + pos.character;
  }

  positionAt(offset: number): vscode.Position {
    const clamped = Math.max(0, Math.min(offset, this.text.length));
    const starts = this.lineStarts();
    let line = 0;
    while (line + 1 < starts.length && (starts[line + 1] ?? Infinity) <= clamped) line++;
    return new vscode.Position(line, clamped - (starts[line] ?? 0));
  }

  get lineCount(): number {
    return this.lineStarts().length;
  }

  lineAt(line: number): {
    text: string;
    range: vscode.Range;
    rangeIncludingLineBreak: vscode.Range;
  } {
    const starts = this.lineStarts();
    const start = starts[line] ?? this.text.length;
    const nextStart = starts[line + 1] ?? this.text.length;
    const rawEnd =
      nextStart < this.text.length || this.text.endsWith("\n") || this.text.endsWith("\r")
        ? nextStart
        : this.text.length;
    const end =
      rawEnd > start && (this.text[rawEnd - 1] === "\n" || this.text[rawEnd - 1] === "\r")
        ? rawEnd - (rawEnd - 2 >= start && this.text[rawEnd - 2] === "\r" ? 2 : 1)
        : rawEnd;
    return {
      text: this.text.slice(start, end),
      range: new vscode.Range(new vscode.Position(line, 0), new vscode.Position(line, end - start)),
      rangeIncludingLineBreak: new vscode.Range(
        new vscode.Position(line, 0),
        this.positionAt(nextStart),
      ),
    };
  }

  getText(range?: vscode.Range): string {
    if (!range) return this.text;
    return this.text.slice(this.offsetAt(range.start), this.offsetAt(range.end));
  }
}

const PROJ = "/cache/sw.fwdata";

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

function rangeOf(
  doc: MockTextDocument,
  needle: string,
): {
  start: vscode.Position;
  end: vscode.Position;
  active: vscode.Position;
  isEmpty: boolean;
} {
  const from = doc.text.indexOf(needle);
  if (from < 0) throw new Error(`missing needle: ${needle}`);
  const start = doc.positionAt(from);
  const end = doc.positionAt(from + needle.length);
  return { start, end, active: end, isEmpty: false };
}

async function setup(doc: MockTextDocument, initialSel?: ReturnType<typeof rangeOf>) {
  h.commands.clear();
  h.infoMessages.length = 0;
  h.panels.length = 0;

  const engine = new FakeEngine({
    analyses: { kitabu: full("kitabu"), ndugu: full("ndugu") },
    known: ["kitabu", "ndugu"],
  });
  await engine.loadProject(PROJ);

  const sel = initialSel ?? {
    start: new vscode.Position(0, 0),
    end: new vscode.Position(0, 0),
    active: new vscode.Position(0, 0),
    isEmpty: true,
  };
  let currentSelection = sel;
  const listeners = new Set<
    (e: { document: vscode.TextDocument; selection: typeof sel; live: boolean }) => void
  >();
  const editors = {
    active: () => ({
      document: doc as unknown as vscode.TextDocument,
      selection: currentSelection as unknown as vscode.Selection,
      live: true,
    }),
    isActive: () => true,
    onDidChangeSelection: (
      cb: (e: { document: vscode.TextDocument; selection: typeof sel; live: boolean }) => void,
    ) => {
      listeners.add(cb);
      return { dispose: () => listeners.delete(cb) };
    },
    onDidChangeActive: () => ({ dispose() {} }),
  } as unknown as Editors;

  const session = {
    project: { cachedPath: PROJ, sourcePath: "/src/sw.fwdata" },
    index: { ws: () => [{ id: "swh", kind: "vern", isDefault: true }], entry: () => undefined },
  };

  const openDocs = new OpenDocuments<vscode.TextDocument>({
    log: () => {},
    source: textSourceOf,
  });
  const feature = register(
    {
      subscriptions: [],
      extensionPath: "/ext",
      extensionUri: { fsPath: "/ext", toString: () => "file:///ext" },
    } as never,
    {
      ensureEngine: async () => engine,
      quietEngine: async () => engine,
      session,
      editors,
      languages: {
        sourcesResolver: async () => (f: { path: string; text: string }) =>
          languageSourcesFor({ projectDefault: "swh" }, f),
      },
      routing: async () => ({
        catalog: [{ project: PROJ, vernacular: ["swh"] }],
        defaultProject: PROJ,
      }),
      grammar: () => ({
        name: "Swahili",
        source: "/src/sw.fwdata",
        index: session.index,
      }),
      label: (p: string) => p,
      sharedLabel: (p: string) => p,
      addedWords: () => undefined,
      editAddedWords: async () => {},
      log: () => {},
      rpcCalls: [],
      openDocs,
    } as never,
  );

  const runCommand = (id: string) => h.commands.get(id)?.() as Promise<void>;
  const moveSelection = (next: ReturnType<typeof rangeOf>) => {
    currentSelection = next;
    for (const cb of listeners)
      cb({ document: doc as unknown as vscode.TextDocument, selection: next, live: true });
  };

  return { feature, runCommand, moveSelection };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("analysis skipped no-language words (#680)", () => {
  it("carries skippedNoLanguage for a mixed tagged and untagged fwmd selection", async () => {
    const md = '---\nfwmd: 1\nvernacular: "swh"\n---\n\nOne two three [kitabu]{.v} [ndugu]{.v}\n';
    const doc = new MockTextDocument("/ws/note.fw.md", md);
    const { feature, runCommand } = await setup(
      doc,
      rangeOf(doc, "One two three [kitabu]{.v} [ndugu]{.v}"),
    );
    await runCommand("vern.showAnalysis");
    expect(feature.lastSelection()?.items.map((i) => i.word)).toEqual(["kitabu", "ndugu"]);
    expect(feature.lastSelection()?.skippedNoLanguage).toBe(3);
  });

  it("shows the selection list and skipped count when 1 tagged word and untagged words are selected", async () => {
    const md = '---\nfwmd: 1\nvernacular: "swh"\n---\n\nPlain note [kitabu]{.v}\n';
    const doc = new MockTextDocument("/ws/note.fw.md", md);
    const { feature, runCommand } = await setup(doc, rangeOf(doc, "Plain note [kitabu]{.v}"));
    await runCommand("vern.showAnalysis");
    expect(feature.lastSelection()?.items.map((i) => i.word)).toEqual(["kitabu"]);
    expect(feature.lastSelection()?.skippedNoLanguage).toBe(2);
    expect(feature.lastSelection()?.mode).toBe("full");
    expect(feature.lastAnalysis()?.word).toBe("kitabu");
  });

  it("explains skipped untagged words when only untagged words are selected (singular and plural)", async () => {
    const md = '---\nfwmd: 1\nvernacular: "swh"\n---\n\nHello\n\nOne two three\n';
    const doc = new MockTextDocument("/ws/note.fw.md", md);
    const t = await setup(doc, rangeOf(doc, "Hello"));
    await t.runCommand("vern.showAnalysis");
    expect(h.infoMessages).toEqual([
      "Vern: 1 selected word has no language marked and was skipped.",
    ]);

    const t2 = await setup(doc, rangeOf(doc, "One two three"));
    await t2.runCommand("vern.showAnalysis");
    expect(h.infoMessages).toEqual([
      "Vern: 3 selected words have no language marked and were skipped.",
    ]);
  });

  it("explains skipped untagged words for showDocumentAnalysis on an untagged fwmd document", async () => {
    const md = '---\nfwmd: 1\nvernacular: "swh"\n---\n\nOnly plain prose here.\n';
    const doc = new MockTextDocument("/ws/note.fw.md", md);
    const t = await setup(doc);
    await t.runCommand("vern.showDocumentAnalysis");
    expect(h.infoMessages).toEqual([
      "Vern: 4 words in this document have no language marked and were skipped.",
    ]);

    const md1 = '---\nfwmd: 1\nvernacular: "swh"\n---\n\nAlone\n';
    const doc1 = new MockTextDocument("/ws/one.fw.md", md1);
    const t1 = await setup(doc1);
    await t1.runCommand("vern.showDocumentAnalysis");
    expect(h.infoMessages).toEqual([
      "Vern: 1 word in this document has no language marked and was skipped.",
    ]);
  });

  it("carries skippedNoLanguage on showDocumentAnalysis for a mixed fwmd document", async () => {
    const md = '---\nfwmd: 1\nvernacular: "swh"\n---\n\nTwo words [kitabu]{.v}\n';
    const doc = new MockTextDocument("/ws/note.fw.md", md);
    const { feature, runCommand } = await setup(doc);
    await runCommand("vern.showDocumentAnalysis");
    expect(feature.lastSelection()?.scope).toBe("document");
    expect(feature.lastSelection()?.items.map((i) => i.word)).toEqual(["kitabu"]);
    expect(feature.lastSelection()?.skippedNoLanguage).toBe(2);
  });

  it("keeps 'Vern: no vernacular words there.' when nothing is skipped", async () => {
    const doc = new MockTextDocument("/ws/punct.txt", "   ... !!!   ", "plaintext");
    const { feature, runCommand } = await setup(doc, rangeOf(doc, "... !!!"));
    await runCommand("vern.showAnalysis");
    expect(feature.lastSelection()).toBeUndefined();
    expect(h.infoMessages).toEqual(["Vern: no vernacular words there."]);
  });

  it("passes skippedNoLanguage when selection-following a mixed selection and clears it on a clean selection", async () => {
    vi.useFakeTimers();
    const flush = async () => {
      await vi.advanceTimersByTimeAsync(200);
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };
    const md = '---\nfwmd: 1\nvernacular: "swh"\n---\n\nTwo words [kitabu]{.v} [ndugu]{.v}\n';
    const doc = new MockTextDocument("/ws/note.fw.md", md);
    const { feature, runCommand, moveSelection } = await setup(
      doc,
      rangeOf(doc, "[kitabu]{.v} [ndugu]{.v}"),
    );
    await runCommand("vern.showAnalysis");
    expect(feature.lastSelection()?.skippedNoLanguage).toBeUndefined();

    // Drag across untagged + 1 tagged word while panel is open.
    moveSelection(rangeOf(doc, "Two words [kitabu]{.v}"));
    await flush();
    expect(feature.lastSelection()?.skippedNoLanguage).toBe(2);
    expect(feature.lastSelection()?.items.map((i) => i.word)).toEqual(["kitabu"]);

    // Subsequent clean multi-word selection clears skippedNoLanguage.
    moveSelection(rangeOf(doc, "[kitabu]{.v} [ndugu]{.v}"));
    await flush();
    expect(feature.lastSelection()?.items.map((i) => i.word)).toEqual(["kitabu", "ndugu"]);
    expect(feature.lastSelection()?.skippedNoLanguage).toBeUndefined();
  });

  it("does not report named-but-unrouted languages or plain files as having no language marked", async () => {
    const fwmd = '---\nfwmd: 1\nvernacular: "swh"\n---\n\n[bonjour]{lang="fr"} [kitabu]{.v}\n';
    const docFr = new MockTextDocument("/ws/fr.fw.md", fwmd);
    const tFr = await setup(docFr, rangeOf(docFr, '[bonjour]{lang="fr"} [kitabu]{.v}'));
    await tFr.runCommand("vern.showAnalysis");
    expect(tFr.feature.lastSelection()).toBeUndefined();
    expect(tFr.feature.lastAnalysis()?.word).toBe("kitabu");

    const plainMd = new MockTextDocument("/ws/plain.md", "kitabu ndugu\n", "markdown");
    const tMd = await setup(plainMd, rangeOf(plainMd, "kitabu ndugu"));
    await tMd.runCommand("vern.showAnalysis");
    expect(tMd.feature.lastSelection()?.skippedNoLanguage).toBeUndefined();

    const plainTxt = new MockTextDocument("/ws/plain.txt", "kitabu ndugu\n", "plaintext");
    const tTxt = await setup(plainTxt, rangeOf(plainTxt, "kitabu ndugu"));
    await tTxt.runCommand("vern.showAnalysis");
    expect(tTxt.feature.lastSelection()?.skippedNoLanguage).toBeUndefined();
  });

  it("clips partial and whitespace-only untagged selections and excludes touching boundaries", async () => {
    const md =
      '---\nfwmd: 1\nvernacular: "swh"\n---\n\none two three four five six seven eight nine ten\n';
    const doc = new MockTextDocument("/ws/ten.fw.md", md);
    const tPart = await setup(doc, rangeOf(doc, "two three"));
    await tPart.runCommand("vern.showAnalysis");
    expect(h.infoMessages).toEqual([
      "Vern: 2 selected words have no language marked and were skipped.",
    ]);

    const spaceStart = md.indexOf("two") - 1;
    const tSpace = await setup(doc, {
      start: doc.positionAt(spaceStart),
      end: doc.positionAt(spaceStart + 1),
      active: doc.positionAt(spaceStart + 1),
      isEmpty: false,
    });
    await tSpace.runCommand("vern.showAnalysis");
    expect(h.infoMessages).toEqual(["Vern: no vernacular words there."]);

    for (const body of ["Hello[kitabu]{.v}\n", "[kitabu]{.v}Hello\n"]) {
      const touchDoc = new MockTextDocument(
        "/ws/touch.fw.md",
        `---\nfwmd: 1\nvernacular: "swh"\n---\n\n${body}`,
      );
      const tTouch = await setup(touchDoc, rangeOf(touchDoc, "[kitabu]{.v}"));
      await tTouch.runCommand("vern.showAnalysis");
      expect(tTouch.feature.lastSelection()).toBeUndefined();
      expect(tTouch.feature.lastAnalysis()?.word).toBe("kitabu");
    }
  });

  it("shows selection list for an unparsed single word with untagged words and for 1+N document scope", async () => {
    const md = '---\nfwmd: 1\nvernacular: "swh"\n---\n\nPlain note [unknownword]{.v}\n';
    const doc = new MockTextDocument("/ws/unk.fw.md", md);
    const tSel = await setup(doc, rangeOf(doc, "Plain note [unknownword]{.v}"));
    await tSel.runCommand("vern.showAnalysis");
    expect(tSel.feature.lastSelection()?.items[0]?.word).toBe("unknownword");
    expect(tSel.feature.lastSelection()?.items[0]?.analysis.status).toBe("no-parse");
    expect(tSel.feature.lastSelection()?.skippedNoLanguage).toBe(2);

    const tDoc = await setup(doc);
    await tDoc.runCommand("vern.showDocumentAnalysis");
    expect(tDoc.feature.lastSelection()?.scope).toBe("document");
    expect(tDoc.feature.lastSelection()?.items.map((i) => i.word)).toEqual(["unknownword"]);
    expect(tDoc.feature.lastSelection()?.skippedNoLanguage).toBe(2);
  });

  it("shows only one toast when cursor is in untagged FWMD text with an empty selection", async () => {
    const md = '---\nfwmd: 1\nvernacular: "swh"\n---\n\nUntagged word\n';
    const doc = new MockTextDocument("/ws/cursor.fw.md", md);
    const at = doc.positionAt(md.indexOf("Untagged") + 2);
    const t = await setup(doc, { start: at, end: at, active: at, isEmpty: true });
    await t.runCommand("vern.showAnalysis");
    expect(h.infoMessages).toHaveLength(1);
    expect(h.infoMessages[0]).toBe(
      "Vern: no Vern project matches the language of this text, so there is no analysis.",
    );
  });
});
