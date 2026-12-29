import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { ProjectEvent } from "../project-registry.ts";

const here = dirname(fileURLToPath(import.meta.url));

const h = vi.hoisted(() => {
  class FakeTabInputCustom {
    readonly uri: { toString(): string; fsPath: string };
    readonly viewType: string;
    constructor(uri: { toString(): string; fsPath: string }, viewType: string) {
      this.uri = uri;
      this.viewType = viewType;
    }
  }

  class FakeTabInputText {
    readonly uri: { toString(): string; fsPath: string };
    constructor(uri: { toString(): string; fsPath: string }) {
      this.uri = uri;
    }
  }

  return {
    FakeTabInputCustom,
    FakeTabInputText,
    commands: new Map<string, (...args: unknown[]) => unknown>(),
    executed: [] as { cmd: string; args: unknown[] }[],
    provider: undefined as
      | undefined
      | { resolveCustomTextEditor(doc: unknown, panel: unknown): Promise<void> },
    handlers: undefined as undefined | Record<string, (p?: unknown) => unknown>,
    config: { "interlinear.mode": "glosses" as string },
    configWorkspace: undefined as string | undefined,
    configTargets: [] as number[],
    configListeners: [] as ((e: { affectsConfiguration(k: string): boolean }) => void)[],
    docListeners: [] as ((e: { document: unknown; contentChanges: readonly unknown[] }) => void)[],
    activeTab: undefined as unknown,
    activeTextEditor: undefined as
      | undefined
      | { document: { uri: { toString(): string; fsPath: string } } },
    statusBar: {
      text: "",
      tooltip: "",
      command: "",
      shown: false,
      show() {
        this.shown = true;
      },
      hide() {
        this.shown = false;
      },
      dispose() {},
    },
    quickPickChoice: undefined as unknown,
  };
});

vi.mock("vscode", () => ({
  StatusBarAlignment: { Right: 2, Left: 1 },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  TabInputCustom: h.FakeTabInputCustom,
  TabInputText: h.FakeTabInputText,
  Range: class {
    readonly start: unknown;
    readonly end: unknown;
    constructor(start: unknown, end: unknown) {
      this.start = start;
      this.end = end;
    }
  },
  WorkspaceEdit: class {
    replace() {}
  },
  window: {
    tabGroups: {
      get activeTabGroup() {
        return { activeTab: h.activeTab };
      },
      onDidChangeTabs: () => ({ dispose() {} }),
      onDidChangeTabGroups: () => ({ dispose() {} }),
    },
    get activeTextEditor() {
      return h.activeTextEditor;
    },
    createStatusBarItem: () => h.statusBar,
    registerCustomEditorProvider: (_id: string, p: typeof h.provider) => {
      h.provider = p;
      return { dispose() {} };
    },
    showQuickPick: async (items: unknown[]) => h.quickPickChoice ?? items[0],
  },
  commands: {
    registerCommand: (id: string, fn: (...args: unknown[]) => unknown) => {
      h.commands.set(id, fn);
      return { dispose() {} };
    },
    executeCommand: async (cmd: string, ...args: unknown[]) => {
      h.executed.push({ cmd, args });
    },
  },
  workspace: {
    getConfiguration: () => ({
      get: (k: string) => (h.config as Record<string, unknown>)[k],
      inspect: () => ({ workspaceValue: h.configWorkspace }),
      update: async (k: string, v: unknown, target: number) => {
        h.configTargets.push(target);
        (h.config as Record<string, unknown>)[k] = v;
        for (const l of h.configListeners) l({ affectsConfiguration: (s) => s === `vern.${k}` });
      },
    }),
    onDidChangeConfiguration: (l: (e: { affectsConfiguration(k: string): boolean }) => void) => {
      h.configListeners.push(l);
      return { dispose() {} };
    },
    onDidChangeTextDocument: (
      l: (e: { document: unknown; contentChanges: readonly unknown[] }) => void,
    ) => {
      h.docListeners.push(l);
      return { dispose() {} };
    },
    applyEdit: async () => true,
  },
}));

vi.mock("../webview-panel.ts", () => ({
  pageRoot: () => "",
  wirePage: (_c: unknown, _w: unknown, page: { handlers: typeof h.handlers }) => {
    h.handlers = page.handlers;
  },
}));

vi.mock("../code-extractors.ts", () => ({
  loadCodeExtractors: () => ({}),
}));

import {
  INTERLINEAR_SET_MODE_COMMAND,
  INTERLINEAR_TOGGLE_COMMAND,
  INTERLINEAR_VIEW_TYPE,
  interlinearStatusLabel,
  parseInterlinearMode,
  register,
} from "./interlinear.ts";

describe("interlinear helpers", () => {
  it("parses modes with safe default and formats status labels", () => {
    expect(parseInterlinearMode("glosses")).toBe("glosses");
    expect(parseInterlinearMode("morphemes")).toBe("morphemes");
    expect(parseInterlinearMode("both")).toBe("both");
    expect(parseInterlinearMode("bogus")).toBe("glosses");
    expect(interlinearStatusLabel("glosses")).toBe("$(list-flat) Interlinear: Glosses");
    expect(interlinearStatusLabel("morphemes")).toBe("$(list-flat) Interlinear: Morphemes");
    expect(interlinearStatusLabel("both")).toBe("$(list-flat) Interlinear: Both");
  });
});

describe("interlinear feature registration and toggling", () => {
  it("toggles between plain text and vern.interlinearEditor and updates status pill", async () => {
    h.executed.length = 0;
    h.config["interlinear.mode"] = "glosses";
    h.configListeners.length = 0;
    h.docListeners.length = 0;

    let projectEventListener: ((e: ProjectEvent) => void) | undefined;
    const feature = register({ subscriptions: [], extensionPath: "/ext" } as never, {
      hasProject: () => false,
      projectName: () => undefined,
      languages: {
        sourcesResolver: async () => undefined,
        invalidate: () => {},
        resolve: async () => undefined,
        vernacularFor: async () => undefined,
      },
      routing: async () => ({ catalog: [] }),
      quietEngine: async () => undefined,
      grammar: () => undefined,
      sharedLabel: (p) => p,
      onProjectEvent: (l) => {
        projectEventListener = l;
        return { dispose() {} };
      },
      log: () => {},
      rpcCalls: [],
    });

    const uri = { toString: () => "file:///john1.usfm", fsPath: "/john1.usfm" };
    h.activeTextEditor = { document: { uri } };
    h.activeTab = { input: new h.FakeTabInputText(uri) };
    await h.commands.get(INTERLINEAR_TOGGLE_COMMAND)?.();
    expect(h.executed.at(-1)).toEqual({
      cmd: "vscode.openWith",
      args: [uri, INTERLINEAR_VIEW_TYPE],
    });

    // Simulate opening the custom editor
    const posted: unknown[] = [];
    let onDispose: (() => void) | undefined;
    await h.provider?.resolveCustomTextEditor(
      {
        uri,
        version: 1,
        languageId: "usfm",
        getText: () => "\\v 1 habari",
        positionAt: (n: number) => ({ line: 0, character: n }),
      },
      {
        active: true,
        webview: { options: {}, postMessage: (m: unknown) => posted.push(m) },
        onDidChangeViewState: () => ({ dispose() {} }),
        onDidDispose: (fn: () => void) => {
          onDispose = fn;
          return { dispose() {} };
        },
      },
    );
    expect(feature.activeCount()).toBe(1);
    h.activeTab = { input: new h.FakeTabInputCustom(uri, INTERLINEAR_VIEW_TYPE) };
    h.quickPickChoice = { label: "Both", mode: "both" };
    await h.commands.get(INTERLINEAR_SET_MODE_COMMAND)?.();
    expect(h.config["interlinear.mode"]).toBe("both");
    expect(h.statusBar.shown).toBe(true);
    expect(h.statusBar.text).toBe("$(list-flat) Interlinear: Both");

    // Ready pushes doc with hasProject: false
    await h.handlers?.["interlinear.ready"]?.();
    expect(posted.some((m) => (m as { type?: string }).type === "interlinear.doc")).toBe(true);

    // Toggle while custom editor is active switches back to default
    await h.commands.get(INTERLINEAR_TOGGLE_COMMAND)?.();
    expect(h.executed.at(-1)).toEqual({
      cmd: "vscode.openWith",
      args: [uri, "default"],
    });

    // Lifecycle event clears state without throwing
    projectEventListener?.({
      kind: "closed",
      oldCopy: "/p",
      set: {
        entries: [],
        defaultCopy: undefined,
        defaultSource: undefined,
        catalog: [],
        sources: [],
      },
    });

    // Dispose cleans up panel and hides status bar
    onDispose?.();
    expect(feature.activeCount()).toBe(0);
    expect(h.statusBar.shown).toBe(false);
  });

  it("honors uri arg in toggle, writes mode to workspace when set, ignores empty contentChanges, and surfaces sourcesResolver errors", async () => {
    h.executed.length = 0;
    h.configTargets.length = 0;
    h.configWorkspace = "glosses";
    h.configListeners.length = 0;
    h.docListeners.length = 0;

    register({ subscriptions: [], extensionPath: "/ext" } as never, {
      hasProject: () => true,
      projectName: () => "Swahili",
      languages: {
        sourcesResolver: async () => {
          throw new Error("bad config json");
        },
        invalidate: () => {},
        resolve: async () => undefined,
        vernacularFor: async () => undefined,
      },
      routing: async () => ({ catalog: [] }),
      quietEngine: async () => undefined,
      grammar: () => undefined,
      sharedLabel: (p) => p,
      log: () => {},
      rpcCalls: [],
    });

    const otherUri = { toString: () => "file:///other.usfm", fsPath: "/other.usfm" };
    h.activeTextEditor = {
      document: { uri: { toString: () => "file:///active.usfm", fsPath: "/active.usfm" } },
    };
    h.activeTab = { input: new h.FakeTabInputText(h.activeTextEditor.document.uri) };
    await h.commands.get(INTERLINEAR_TOGGLE_COMMAND)?.(otherUri);
    expect(h.executed.at(-1)).toEqual({
      cmd: "vscode.openWith",
      args: [otherUri, INTERLINEAR_VIEW_TYPE],
    });

    h.quickPickChoice = { label: "Morphemes", mode: "morphemes" };
    await h.commands.get(INTERLINEAR_SET_MODE_COMMAND)?.();
    expect(h.configTargets.at(-1)).toBe(2); // ConfigurationTarget.Workspace

    const posted: { type: string; payload?: { message?: string } }[] = [];
    const getText = vi.fn(() => "\\v 1 habari");
    const doc = {
      uri: otherUri,
      version: 1,
      languageId: "usfm",
      getText,
      positionAt: (n: number) => ({ line: 0, character: n }),
    };
    await h.provider?.resolveCustomTextEditor(doc, {
      active: true,
      webview: {
        options: {},
        postMessage: (m: { type: string; payload?: { message?: string } }) => posted.push(m),
      },
      onDidChangeViewState: () => ({ dispose() {} }),
      onDidDispose: () => ({ dispose() {} }),
    });
    await h.handlers?.["interlinear.ready"]?.();
    const errStatus = posted.find((m) => m.type === "interlinear.status");
    expect(errStatus?.payload?.message).toContain("bad config json");

    // Save/dirty-state event with empty contentChanges is ignored
    const callsBefore = getText.mock.calls.length;
    for (const l of h.docListeners) l({ document: doc, contentChanges: [] });
    expect(getText.mock.calls.length).toBe(callsBefore);
  });
});

describe("package.json interlinear manifest (#767)", () => {
  const pkg = JSON.parse(readFileSync(join(here, "..", "..", "package.json"), "utf8")) as {
    scripts: { build: string };
    contributes: {
      customEditors: {
        viewType: string;
        priority: string;
        selector: { filenamePattern: string }[];
      }[];
      commands: { command: string }[];
      menus: Record<string, { command: string; when?: string }[]>;
      configuration: { properties: Record<string, { enum?: string[]; default?: string }> };
    };
  };

  it("declares option-priority custom editor, commands, editor/title button, setting, and vite build", () => {
    const ce = pkg.contributes.customEditors.find((e) => e.viewType === INTERLINEAR_VIEW_TYPE);
    expect(ce).toBeDefined();
    expect(ce?.priority).toBe("option");
    expect(ce?.selector.map((s) => s.filenamePattern)).toEqual(
      expect.arrayContaining(["*.usfm", "*.sfm", "*.usx", "*.txt", "*.md", "*.markdown"]),
    );
    expect(ce?.selector.map((s) => s.filenamePattern)).not.toContain("*.fw.md");
    expect(ce?.selector.map((s) => s.filenamePattern)).not.toContain("*.fwmd");
    expect(pkg.contributes.commands.some((c) => c.command === INTERLINEAR_TOGGLE_COMMAND)).toBe(
      true,
    );
    expect(pkg.contributes.commands.some((c) => c.command === INTERLINEAR_SET_MODE_COMMAND)).toBe(
      true,
    );
    expect(
      pkg.contributes.menus["editor/title"]?.some((m) => m.command === INTERLINEAR_TOGGLE_COMMAND),
    ).toBe(true);
    expect(pkg.contributes.configuration.properties["vern.interlinear.mode"]).toMatchObject({
      enum: ["glosses", "morphemes", "both"],
      default: "glosses",
    });
    expect(pkg.scripts.build).toContain("vite.interlinear.config.ts");
  });
});
