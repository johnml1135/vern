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
    config: { enabled: true, incomplete: "off", debounceMs: 500, maxWords: 5000 } as Record<
      string,
      unknown
    >,
    docs: [] as unknown[],
    diagnostics: new Map<string, unknown[]>(),
  };
  return { listeners, on, state };
});

vi.mock("vscode", () => ({
  DiagnosticSeverity: { Warning: 1, Hint: 3 },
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
  CodeAction: class {},
  CodeActionKind: { QuickFix: "quickfix" },
  WorkspaceEdit: class {},
  languages: {
    createDiagnosticCollection: () => ({
      set: (uri: { toString(): string }, d: unknown[]) =>
        h.state.diagnostics.set(uri.toString(), d),
      delete: (uri: { toString(): string }) => h.state.diagnostics.delete(uri.toString()),
      dispose: () => {},
    }),
    registerCodeActionsProvider: () => ({ dispose: () => {} }),
  },
  workspace: {
    getConfiguration: () => ({ get: (k: string) => h.state.config[k] }),
    get textDocuments() {
      return h.state.docs;
    },
    onDidOpenTextDocument: h.on("open"),
    onDidChangeTextDocument: h.on("change"),
    onDidCloseTextDocument: h.on("close"),
    onDidChangeConfiguration: h.on("config"),
  },
}));

import { register } from "./spellcheck.ts";

const mkDoc = (name: string, version = 1) => ({
  uri: { scheme: "file", toString: () => `file:///${name}` },
  version,
  positionAt: (n: number) => n,
});
const fire = (name: string, e?: unknown) => {
  for (const l of h.listeners[name] ?? []) l(e);
};

function setup() {
  const engineChanged: (() => void)[] = [];
  const words: RoutedWord[] = [{ text: "bad", start: 0, end: 3, project: "/p" }];
  const engine = {
    state: { kind: "idle" },
    check: async (w: string[]) => ({
      ok: true as const,
      value: w.map(() => ({ status: "misspelled" as const })),
    }),
    suggest: async () => ({ ok: false as const, error: { code: "unsupported_op", message: "" } }),
  } as unknown as PanGlossEngine;
  const ctx = { subscriptions: [] as { dispose(): void }[] };
  const deps = {
    analysis: () => ({ isVernDocument: () => true, quietWords: async () => words }) as never,
    quietEngine: async () => engine,
    hasProject: () => true,
    onEngineChange: (fn: () => void) => {
      engineChanged.push(fn);
      return { dispose: () => {} };
    },
    log: () => {},
  };
  const feature = register(ctx as never, deps);
  return { feature, engineChanged };
}

describe("features/spellcheck lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const k of Object.keys(h.listeners)) delete h.listeners[k];
    h.state.docs = [];
    h.state.diagnostics.clear();
    h.state.config = { enabled: true, incomplete: "off", debounceMs: 500, maxWords: 5000 };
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
