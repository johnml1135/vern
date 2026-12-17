import { FakeEngine, type WordAnalysis } from "@vern/engine";
import { describe, expect, it, vi } from "vitest";

// Only what the hover provider touches is real: the feature's own code, its controller and the fake engine.
const h = vi.hoisted(() => ({ providers: [] as { provideHover: (...a: never[]) => unknown }[] }));
vi.mock("vscode", () => {
  class Range {
    start: number;
    end: number;
    constructor(start: number, end: number) {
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
    Range,
    MarkdownString,
    Hover,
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
      getConfiguration: () => ({ get: () => [{ language: "plaintext" }] }),
      onDidCloseTextDocument: none,
      onDidChangeConfiguration: none,
    },
    env: { clipboard: { writeText: async () => undefined } },
  };
});

import { register } from "./analysis.ts";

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

async function hoverAnswered(closeMeanwhile: boolean): Promise<unknown> {
  {
    h.providers.length = 0;
    const open = { project: { cachedPath: "/c" } as unknown, index: {} as unknown };
    const session = open as never;
    let release: () => void = () => {};
    let started: () => void = () => {};
    const lookupStarted = new Promise<void>((r) => (started = r));
    const gate = new Promise<void>((r) => (release = r));
    const engine = new FakeEngine({ analyses: { word: full("word") }, known: ["word"] });
    await engine.loadProject("/c");
    const index = { ws: () => [], entry: () => undefined };
    register(
      { subscriptions: [], extensionPath: "/nonexistent" } as never,
      {
        ensureEngine: async () => {
          started(); // the lookup is under way: the project is still open here
          await gate; // and is held until the test says
          return engine;
        },
        quietEngine: async () => engine,
        session,
        languages: { sourcesResolver: async () => undefined } as never,
        routing: async () => ({
          catalog: [{ project: "/c", vernacular: ["x"] }],
          defaultProject: "/c",
        }),
        grammar: () => ({ name: "p", index }) as never,
        log: () => {},
        rpcCalls: [],
      } as never,
    );
    const provider = h.providers.at(-1);
    const doc = {
      uri: { toString: () => "file:///a.txt", fsPath: "/a.txt" },
      languageId: "plaintext",
      version: 1,
      getText: () => "word",
      offsetAt: () => 1,
      positionAt: (n: number) => n,
    };
    const token = { isCancellationRequested: false, onCancellationRequested: () => ({}) };
    const pending = provider?.provideHover(doc as never, 1 as never, token as never);
    await lookupStarted;
    // The project is closed while the lookup is still being answered.
    if (closeMeanwhile) {
      open.project = undefined;
      open.index = undefined;
    }
    release();
    return await pending;
  }
}

describe("the hover after the project is closed (#494)", () => {
  it("draws the hover when the project stays open (so the next test can fail)", async () => {
    expect(await hoverAnswered(false)).toBeDefined();
  });

  it("draws nothing when the answer arrives after the close", async () => {
    expect(await hoverAnswered(true)).toBeUndefined();
  });
});
