import { join } from "node:path";
import type {
  AnalyzeOptions,
  LexiconDocument,
  Result,
  RootsResult,
  WordAnalysis,
} from "@vern/engine";
import type { Api } from "@vern/ui/host";
import { describe, expect, it, vi } from "vitest";
import type { ProjectEvent } from "../project-registry.ts";
import { RootsCache } from "../roots-cache.ts";

const h = vi.hoisted(() => ({
  commands: new Map<string, (...args: unknown[]) => unknown>(),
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
  const none = () => ({ dispose() {} });
  return {
    Position: class {
      line: number;
      character: number;
      constructor(line: number, character: number) {
        this.line = line;
        this.character = character;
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
      showInformationMessage: async () => undefined,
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
      getConfiguration: () => ({ get: () => [{ language: "plaintext" }] }),
      onDidCloseTextDocument: none,
      onDidChangeConfiguration: none,
    },
    env: { clipboard: { writeText: async () => undefined } },
  };
});

import { register } from "./analysis.ts";
import { Editors } from "./editors.ts";

const sig = (id: string, label: string) => ({
  id,
  pos: { id: label, label },
  features: [],
  mpr: [],
  canonicalEncoding: "",
  entryCount: 1,
});

const rootsDoc = (id: string, stem: string, gloss: string, posLabel: string): LexiconDocument =>
  ({
    version: 1,
    grammar: "g",
    glossLanguage: "en",
    grammarFingerprint: null,
    signatures: [sig("sig1", posLabel)],
    entries: [{ id, stem, gloss, signatures: ["sig1"] }],
  }) as unknown as LexiconDocument;

const suppliedAnalysis = (word: string, suppliedEntry: string, gloss: string): WordAnalysis => ({
  word,
  detail: "full",
  status: "ok",
  analyses: [
    {
      id: "a",
      index: 0,
      surface: word,
      morphs: [
        {
          id: "m1",
          form: word,
          gloss,
          slot: "stem",
          suppliedEntry,
        } as unknown as WordAnalysis["analyses"][number]["morphs"][number],
      ],
      guessed: false,
    },
  ],
  capped: false,
  guessed: false,
  workSteps: 0,
  elapsedMs: 0,
});

interface FakeProjectEngine {
  calls: string[];
  emitLexicon(): void;
  engine: {
    analyze(word: string, opts?: AnalyzeOptions): Promise<Result<WordAnalysis>>;
    onLexicon(listener: () => void): () => void;
    onStateChange(listener: () => void): () => void;
  };
}

function makeProjectEngine(makeAnalysis: (word: string) => WordAnalysis): FakeProjectEngine {
  const calls: string[] = [];
  const lexListeners = new Set<() => void>();
  return {
    calls,
    emitLexicon: () => {
      for (const l of lexListeners) l();
    },
    engine: {
      analyze: async (word) => {
        calls.push(word);
        return { ok: true, value: makeAnalysis(word) };
      },
      onLexicon: (l) => {
        lexListeners.add(l);
        return () => lexListeners.delete(l);
      },
      onStateChange: () => () => {},
    },
  };
}

const PROJ_A = "/cache/a.fwdata";
const PROJ_B = "/cache/b.fwdata";
const WS = "/ws";

function setup() {
  h.commands.clear();
  h.panels.length = 0;

  const docs = new Map<string, RootsResult<LexiconDocument | undefined>>([
    ["ta", { ok: true, value: rootsDoc("pgl_a", "zog", "tree-A", "Noun") }],
    ["sw", { ok: true, value: rootsDoc("pgl_b", "zog", "stone-B", "Verb") }],
  ]);
  const langs: Record<string, string> = { [PROJ_A]: "ta", [PROJ_B]: "sw" };
  const readSpy = vi.fn(
    (_dir: string, lang: string): RootsResult<LexiconDocument | undefined> =>
      docs.get(lang) ?? { ok: true, value: undefined },
  );
  const rootsCache = new RootsCache({
    folder: () => WS,
    langOf: (p) => langs[p],
    read: readSpy,
  });

  const engineA = makeProjectEngine((w) => suppliedAnalysis(w, "pgl_a", "tree-A"));
  const engineB = makeProjectEngine((w) => suppliedAnalysis(w, "pgl_b", "stone-B"));
  const engines = new Map<string, FakeProjectEngine>([
    [PROJ_A, engineA],
    [PROJ_B, engineB],
  ]);

  const session = {
    project: { cachedPath: PROJ_A, sourcePath: "/src/a.fwdata" },
    index: { ws: () => [{ id: "ta", kind: "vern", isDefault: true }], entry: () => undefined },
  };
  const grammars = new Map<string, { name: string; source: string; index: typeof session.index }>([
    [
      PROJ_A,
      {
        name: "Alpha",
        source: "/src/a.fwdata",
        index: { ws: () => [{ id: "ta", kind: "vern", isDefault: true }], entry: () => undefined },
      },
    ],
    [
      PROJ_B,
      {
        name: "Beta",
        source: "/src/b.fwdata",
        index: { ws: () => [{ id: "sw", kind: "vern", isDefault: true }], entry: () => undefined },
      },
    ],
  ]);

  const ensureEngine = vi.fn(
    async (p?: string) => engines.get(p ?? session.project.cachedPath)?.engine,
  );
  const editAddedWords = vi.fn(async () => {});
  const updateAddedStem = vi.fn(async () => {});
  const removeAddedStem = vi.fn(async () => {});
  const addedWords = vi.fn((p?: string) => {
    const cached = p ?? session.project.cachedPath;
    const got = rootsCache.get(cached);
    return got ? { doc: got.doc, file: `.pangloss/roots.${langs[cached]}.json` } : undefined;
  });

  const onRootsChanged = vi.fn((p?: string) => {
    rootsCache.forget(p ?? session.project.cachedPath);
  });
  let projectListener = (_e: ProjectEvent) => {};
  const feature = register(
    {
      subscriptions: [],
      extensionPath: "/ext",
      extensionUri: { fsPath: "/ext", toString: () => "file:///ext" },
    } as never,
    {
      ensureEngine,
      quietEngine: ensureEngine,
      session,
      editors: new Editors(),
      languages: { sourcesResolver: async () => undefined },
      routing: async () => ({ catalog: [] }),
      grammar: (p?: string) => grammars.get(p ?? session.project.cachedPath),
      label: (p: string) => p,
      sharedLabel: (p: string) => p,
      addedWords,
      onRootsChanged,
      editAddedWords,
      updateAddedStem,
      removeAddedStem,
      onProjectEvent: (l: (e: ProjectEvent) => void) => {
        projectListener = l;
        return { dispose() {} };
      },
      log: () => {},
      rpcCalls: [],
    } as never,
  );

  const show = (arg: { word: string; project?: string }) =>
    h.commands.get("vern.showAnalysis")?.(arg) as Promise<void>;

  const client = () => {
    const p = h.panels.at(-1);
    if (!p) throw new Error("expected webview panel");
    let nextId = 1;
    return {
      call<K extends keyof Api>(method: K, params: Api[K]["params"]): Promise<Api[K]["result"]> {
        const id = nextId++;
        return new Promise((resolve, reject) => {
          const listener = (m: unknown) => {
            const r = m as { id?: number; result?: unknown; error?: string };
            if (r?.id !== id) return;
            p.clientListeners.delete(listener);
            if (typeof r.error === "string") reject(new Error(r.error));
            else resolve(r.result as Api[K]["result"]);
          };
          p.clientListeners.add(listener);
          p.webview.receive({ id, method, params });
        });
      },
      dispose() {},
    };
  };

  return {
    feature,
    session,
    grammars,
    engines,
    engineA,
    engineB,
    ensureEngine,
    editAddedWords,
    updateAddedStem,
    removeAddedStem,
    addedWords,
    onRootsChanged,
    rootsCache,
    docs,
    readSpy,
    emitProjectEvent: (e: ProjectEvent) => projectListener(e),
    show,
    client,
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("analysis host wiring for Added stems (#718)", () => {
  it("stems.edit calls editAddedWords with controller.state.analysisProject", async () => {
    const t = setup();
    await t.show({ word: "zog" });
    const rpc = t.client();
    await rpc.call("stems.edit", undefined);
    expect(t.editAddedWords).toHaveBeenLastCalledWith(undefined);

    await t.show({ word: "zog", project: PROJ_B });
    await rpc.call("stems.edit", undefined);
    expect(t.editAddedWords).toHaveBeenLastCalledWith(PROJ_B);
    rpc.dispose();
  });

  it("stems.update and stems.remove forward id and controller.state.analysisProject (#714)", async () => {
    const t = setup();
    await t.show({ word: "zog" });
    const rpc = t.client();
    await rpc.call("stems.update", { id: "pgl_a" });
    expect(t.updateAddedStem).toHaveBeenLastCalledWith("pgl_a", undefined);
    await rpc.call("stems.remove", { id: "pgl_a" });
    expect(t.removeAddedStem).toHaveBeenLastCalledWith("pgl_a", undefined);

    await t.show({ word: "zog", project: PROJ_B });
    await rpc.call("stems.update", { id: "pgl_b" });
    expect(t.updateAddedStem).toHaveBeenLastCalledWith("pgl_b", PROJ_B);
    await rpc.call("stems.remove", { id: "pgl_b" });
    expect(t.removeAddedStem).toHaveBeenLastCalledWith("pgl_b", PROJ_B);
    rpc.dispose();
  });

  it("two projects holding an Added stem of the same form resolve their own roots file", async () => {
    const t = setup();
    await t.show({ word: "zog", project: PROJ_A });
    const rpc = t.client();
    const stateA = await rpc.call("analysis.current", undefined);
    expect(stateA.addedStems).toEqual({
      pgl_a: {
        stem: "zog",
        gloss: "tree-A",
        classes: ["Noun"],
        file: ".pangloss/roots.ta.json",
      },
    });
    expect(t.addedWords).toHaveBeenLastCalledWith(PROJ_A);

    await t.show({ word: "zog", project: PROJ_B });
    const stateB = await rpc.call("analysis.current", undefined);
    expect(stateB.addedStems).toEqual({
      pgl_b: {
        stem: "zog",
        gloss: "stone-B",
        classes: ["Verb"],
        file: ".pangloss/roots.sw.json",
      },
    });
    expect(t.addedWords).toHaveBeenLastCalledWith(PROJ_B);

    // Changing project A's roots does not disturb project B's panel.
    t.engineB.calls.length = 0;
    t.feature.rootsChanged([PROJ_A]);
    await settle();
    expect(t.engineB.calls).toEqual([]);
    rpc.dispose();
  });

  it("drops stale state and avoids ensureEngine(oldProject) when roots change after a project switch (panel open)", async () => {
    const t = setup();
    await t.show({ word: "zog" });
    expect(t.feature.lastAnalysis()?.word).toBe("zog");
    const rpc = t.client();

    // Switch session to B without calling syncGrammar() yet.
    t.session.project = { cachedPath: PROJ_B, sourcePath: "/src/b.fwdata" };
    t.grammars.delete(PROJ_A);
    t.ensureEngine.mockClear();

    t.engineA.emitLexicon();
    await settle();
    expect(t.ensureEngine).not.toHaveBeenCalled();
    const cur = await rpc.call("analysis.current", undefined);
    expect(cur.analysis).toBeUndefined();
    rpc.dispose();
  });

  it("drops stale state and avoids ensureEngine(oldProject) when roots change after a project switch (panel closed)", async () => {
    const t = setup();
    await t.show({ word: "zog" });
    h.panels[0]?.dispose();

    t.session.project = { cachedPath: PROJ_B, sourcePath: "/src/b.fwdata" };
    t.grammars.delete(PROJ_A);
    t.ensureEngine.mockClear();

    t.engineA.emitLexicon();
    await settle();
    expect(t.ensureEngine).not.toHaveBeenCalled();

    // Reopening shows empty state rather than project A's stale analysis.
    await t.show({ word: "zog" });
    expect(t.ensureEngine).toHaveBeenCalledWith(undefined);
    expect(t.engineA.calls).toEqual(["zog"]);
    expect(t.engineB.calls).toEqual(["zog"]);
  });

  it("drops stale state and avoids ensureEngine(oldProject) when rootsChanged fires after a project switch", async () => {
    const t = setup();
    await t.show({ word: "zog" });
    const rpc = t.client();

    t.session.project = { cachedPath: PROJ_B, sourcePath: "/src/b.fwdata" };
    t.grammars.delete(PROJ_A);
    t.ensureEngine.mockClear();

    t.feature.rootsChanged([PROJ_A]);
    await settle();
    expect(t.ensureEngine).not.toHaveBeenCalled();
    const cur = await rpc.call("analysis.current", undefined);
    expect(cur.analysis).toBeUndefined();
    rpc.dispose();
  });

  it("does not re-read disk across repeated analysis.current refreshes, and refreshes on onLexicon and rootsCache invalidation", async () => {
    const t = setup();
    await t.show({ word: "zog", project: PROJ_A });
    const rpc = t.client();
    expect(t.readSpy).toHaveBeenCalledTimes(0);

    const first = await rpc.call("analysis.current", undefined);
    const second = await rpc.call("analysis.current", undefined);
    const third = await rpc.call("analysis.current", undefined);
    expect(t.readSpy).toHaveBeenCalledTimes(1);
    expect(first.addedStems?.pgl_a?.gloss).toBe("tree-A");
    expect(second.addedStems?.pgl_a?.gloss).toBe("tree-A");
    expect(third.addedStems?.pgl_a?.gloss).toBe("tree-A");

    // onLexicon drops the cached roots doc immediately.
    t.docs.set("ta", { ok: true, value: rootsDoc("pgl_a", "zog", "updated-via-lexicon", "Noun") });
    t.engineA.emitLexicon();
    await settle();
    const afterLexicon = await rpc.call("analysis.current", undefined);
    expect(afterLexicon.addedStems?.pgl_a?.gloss).toBe("updated-via-lexicon");
    expect(t.readSpy).toHaveBeenCalledTimes(2);

    // Unreadable file clears the stale cached doc immediately on invalidateFile + redraw.
    t.docs.set("ta", { ok: false, error: { code: "invalid_json", message: "bad json" } });
    t.rootsCache.invalidateFile(join(WS, ".pangloss", "roots.ta.json"));
    const afterBroken = await rpc.call("analysis.current", undefined);
    expect(afterBroken).toMatchObject({ addedStemsUnreadable: ".pangloss/roots.ta.json" });
    expect(afterBroken.addedStems).toBeUndefined();
    rpc.dispose();
  });

  it("does not evict the new open project's roots cache when a stale listener fires after switching A -> B (before syncGrammar)", async () => {
    const t = setup();
    await t.show({ word: "zog" });
    t.rootsCache.get(PROJ_A);
    t.rootsCache.get(PROJ_B);
    const readsBefore = t.readSpy.mock.calls.length;

    // Switch open project to B without calling syncGrammar() yet.
    t.session.project = { cachedPath: PROJ_B, sourcePath: "/src/b.fwdata" };
    t.grammars.delete(PROJ_A);
    t.onRootsChanged.mockClear();

    t.engineA.emitLexicon();
    await settle();

    // Must forget A, never B.
    expect(t.onRootsChanged).toHaveBeenCalledWith(PROJ_A);
    expect(t.onRootsChanged).not.toHaveBeenCalledWith(PROJ_B);
    expect(t.rootsCache.get(PROJ_B)?.doc?.entries[0]?.gloss).toBe("stone-B");
    expect(t.readSpy).toHaveBeenCalledTimes(readsBefore);
  });

  it("unwatches the old open project's engine on ProjectRegistry opened event so a late onLexicon cannot evict B", async () => {
    const t = setup();
    await t.show({ word: "zog" });
    t.rootsCache.get(PROJ_B);
    const readsBefore = t.readSpy.mock.calls.length;

    t.session.project = { cachedPath: PROJ_B, sourcePath: "/src/b.fwdata" };
    t.grammars.delete(PROJ_A);
    t.emitProjectEvent({
      kind: "opened",
      oldCopy: PROJ_A,
      oldSource: "/src/a.fwdata",
      newCopy: PROJ_B,
      source: "/src/b.fwdata",
      set: {
        entries: [],
        defaultCopy: PROJ_B,
        defaultSource: "/src/b.fwdata",
        catalog: [],
        sources: ["/src/b.fwdata"],
      },
    });
    const rpc = t.client();
    await rpc.call("analysis.current", undefined);
    t.onRootsChanged.mockClear();

    t.engineA.emitLexicon();
    await settle();

    expect(t.onRootsChanged).not.toHaveBeenCalled();
    expect(t.rootsCache.get(PROJ_B)?.doc?.entries[0]?.gloss).toBe("stone-B");
    expect(t.readSpy).toHaveBeenCalledTimes(readsBefore);
    rpc.dispose();
  });

  it("does not bind boundDefaultCopy to A when ensureEngine(undefined) spans an A -> B switch (#718)", async () => {
    const t = setup();
    let releaseEngine!: () => void;
    t.ensureEngine.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        releaseEngine = resolve;
      });
      // Simulate engineFor(undefined) resolving B after the switch happened during its await.
      return t.engineB.engine;
    });

    const showing = t.show({ word: "zog" });
    await vi.waitFor(() => expect(releaseEngine).toBeDefined());
    t.session.project = { cachedPath: PROJ_B, sourcePath: "/src/b.fwdata" };
    t.grammars.delete(PROJ_A);
    releaseEngine();
    await showing;

    t.onRootsChanged.mockClear();
    t.engineB.emitLexicon();
    await settle();
    expect(t.onRootsChanged).not.toHaveBeenCalledWith(PROJ_A);
  });

  it("rootsChanged re-analyzes when visible, waits until reopened when hidden, and redraws without ensureEngine when unreadable", async () => {
    const t = setup();
    await t.show({ word: "zog" });
    const panel = h.panels[0];
    if (!panel) throw new Error("expected webview panel");
    const rpc = t.client();
    expect(t.engineA.calls).toEqual(["zog"]);

    // Visible + readable: re-analyzes immediately.
    t.feature.rootsChanged([PROJ_A]);
    await settle();
    expect(t.engineA.calls).toEqual(["zog", "zog"]);

    // Visible + unreadable (reanalyze: false): posts vern.changed without calling ensureEngine.
    t.ensureEngine.mockClear();
    const postedBefore = panel.posted.length;
    t.docs.set("ta", { ok: false, error: { code: "invalid_json", message: "bad json" } });
    t.rootsCache.invalidateFile(join(WS, ".pangloss", "roots.ta.json"));
    t.feature.rootsChanged([PROJ_A], { reanalyze: false });
    await settle();
    expect(t.ensureEngine).not.toHaveBeenCalled();
    expect(panel.posted.slice(postedBefore)).toContainEqual({ type: "vern.changed" });
    const cur = await rpc.call("analysis.current", undefined);
    expect(cur.addedStemsUnreadable).toBe(".pangloss/roots.ta.json");
    rpc.dispose();

    // Hidden: does not call ensureEngine until reopened, then runs the deferred re-analysis once.
    panel.dispose();
    t.ensureEngine.mockClear();
    t.engineA.calls.length = 0;
    t.feature.rootsChanged([PROJ_A]);
    await settle();
    expect(t.ensureEngine).not.toHaveBeenCalled();
    await t.show({ word: "zog" });
    expect(t.engineA.calls).toEqual(["zog"]);
  });
});
