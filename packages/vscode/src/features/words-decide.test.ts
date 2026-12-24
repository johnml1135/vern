import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  interface FakeQuickPick {
    title: string;
    placeholder: string;
    canSelectMany: boolean;
    ignoreFocusOut: boolean;
    items: { label: string; description?: string; item?: unknown }[];
    selectedItems: { label: string; description?: string; item?: unknown }[];
    onAccept?: () => void;
    onHide?: () => void;
    onSelection?: (s: { label: string; description?: string; item?: unknown }[]) => void;
    show(): void;
    dispose(): void;
  }
  const state = {
    visible: false,
    onVisibility: undefined as undefined | ((e: { visible: boolean }) => void),
    commands: new Map<string, (...args: unknown[]) => unknown>(),
    executed: [] as { command: string; args: unknown[] }[],
    infos: [] as string[],
    warnings: [] as string[],
    folders: [{ uri: { fsPath: "/ws" }, name: "ws" }] as
      | { uri: { fsPath: string }; name: string }[]
      | undefined,
    picks: [] as FakeQuickPick[],
    nextPick: undefined as
      | undefined
      | ((pick: FakeQuickPick) => {
          untick?: string[];
          cancel?: boolean;
          empty?: boolean;
          onShown?: (pick: FakeQuickPick) => void;
        }),
    ignoreListener: undefined as undefined | ((word: string) => void),
    projectChangedListener: undefined as undefined | (() => void),
    singleResult: true,
    classifies: [] as string[][],
    classifyMap: new Map<string, string>(),
    wordsByProject: [] as { project: string; words: string[] }[],
  };
  return { state };
});

vi.mock("vscode", () => {
  class EventEmitter<T> {
    #ls: ((e: T) => void)[] = [];
    event = (l: (e: T) => void) => {
      this.#ls.push(l);
      return { dispose: () => {} };
    };
    fire(e: T) {
      for (const l of this.#ls) l(e);
    }
    dispose() {}
  }
  class Base {
    constructor(...a: unknown[]) {
      Object.assign(this, { args: a });
    }
  }
  return {
    EventEmitter,
    TreeItem: Base,
    ThemeIcon: Base,
    ThemeColor: Base,
    MarkdownString: Base,
    Range: Base,
    FileType: { Directory: 2, File: 1 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    commands: {
      registerCommand: (id: string, fn: (...args: unknown[]) => unknown) => {
        h.state.commands.set(id, fn);
        return { dispose() {} };
      },
      executeCommand: async (command: string, ...args: unknown[]) => {
        if (command !== "setContext") h.state.executed.push({ command, args });
        if (command === "vern.spell.ignoreWord" || command === "vern.spell.addWord")
          return h.state.singleResult;
        return undefined;
      },
    },
    window: {
      createTreeView: () => ({
        get visible() {
          return h.state.visible;
        },
        onDidChangeVisibility: (f: (e: { visible: boolean }) => void) => {
          h.state.onVisibility = f;
          return { dispose() {} };
        },
        dispose() {},
        message: undefined,
        selection: [],
      }),
      showInformationMessage: async (message: string) => {
        h.state.infos.push(message);
        return undefined;
      },
      showWarningMessage: async (message: string) => {
        h.state.warnings.push(message);
        return undefined;
      },
      createQuickPick: () => {
        const pick = {
          title: "",
          placeholder: "",
          canSelectMany: false,
          ignoreFocusOut: false,
          items: [] as { label: string; description?: string; item?: unknown }[],
          selectedItems: [] as { label: string; description?: string; item?: unknown }[],
          onAccept: undefined as undefined | (() => void),
          onHide: undefined as undefined | (() => void),
          onSelection: undefined as
            | undefined
            | ((s: { label: string; description?: string; item?: unknown }[]) => void),
          disposed: false,
          onDidChangeSelection: (
            fn: (s: { label: string; description?: string; item?: unknown }[]) => void,
          ) => {
            pick.onSelection = fn;
            return { dispose() {} };
          },
          onDidAccept: (fn: () => void) => {
            pick.onAccept = fn;
            return { dispose() {} };
          },
          onDidHide: (fn: () => void) => {
            pick.onHide = fn;
            return { dispose() {} };
          },
          show() {
            h.state.picks.push(pick);
            const plan = h.state.nextPick?.(pick) ?? {};
            plan.onShown?.(pick);
            queueMicrotask(() => {
              if (plan.cancel) {
                pick.onHide?.();
                return;
              }
              if (plan.empty) {
                pick.selectedItems = [];
                pick.onSelection?.(pick.selectedItems);
              } else if (plan.untick?.length) {
                pick.selectedItems = pick.items.filter((i) => !plan.untick?.includes(i.label));
                pick.onSelection?.(pick.selectedItems);
              }
              pick.onAccept?.();
            });
          },
          dispose() {
            pick.disposed = true;
          },
        };
        return pick;
      },
    },
    workspace: {
      get workspaceFolders() {
        return h.state.folders;
      },
      asRelativePath: (p: string | { fsPath: string }) =>
        (typeof p === "string" ? p : p.fsPath).replace(/^\/ws\//, ""),
      getWorkspaceFolder: () => ({}),
      getConfiguration: () => ({ get: () => undefined }),
      onDidSaveTextDocument: () => ({ dispose() {} }),
      onDidCloseTextDocument: () => ({ dispose() {} }),
      onDidChangeTextDocument: () => ({ dispose() {} }),
      onDidDeleteFiles: () => ({ dispose() {} }),
      onDidRenameFiles: () => ({ dispose() {} }),
      onDidCreateFiles: () => ({ dispose() {} }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
      createFileSystemWatcher: () => ({
        onDidChange: () => ({ dispose() {} }),
        onDidCreate: () => ({ dispose() {} }),
        onDidDelete: () => ({ dispose() {} }),
        dispose() {},
      }),
      fs: {
        stat: async () => ({ type: 1 }),
        readDirectory: async () => [],
      },
    },
  };
});

vi.mock("@vern/engine", async (orig) => ({
  ...(await orig<typeof import("@vern/engine")>()),
  workspaceWordforms: async () => ({
    ok: true,
    value: {
      groups: h.state.wordsByProject.map((g) => ({
        project: g.project,
        wordforms: new Map(
          g.words.map((w) => [w, { count: 1, perFile: new Map([["a.md", 1]]), occurrences: [] }]),
        ),
      })),
      skipped: [],
      readErrors: [],
      truncated: 0,
      unrouted: new Map(),
      filesRead: new Set(["a.md"]),
      filesOmitted: 0,
    },
  }),
}));

import { register } from "./words.ts";

const uri = (p: string) => ({ scheme: "file", fsPath: p });

const wordNode = (
  word: string,
  group: "unknown" | "undecided" | "accepted" | "ignored" = "unknown",
  project: string | undefined = "/p/ta",
) => ({
  kind: "word" as const,
  project,
  group,
  row: {
    word,
    count: 1,
    files: 1,
    verdict: {
      class: group === "undecided" ? "incomplete" : group,
      bucket: group === "accepted" ? "accepted" : group === "ignored" ? "ignored" : "unknown",
    },
  },
});

async function setup(opts?: {
  catalog?: { project: string; vernacular: string[] }[];
  ignoreResult?: (root: string, lang: string | undefined, words: readonly string[]) => boolean;
  addResult?: (root: string, lang: string | undefined, words: readonly string[]) => boolean;
  wordsByProject?: { project: string; words: string[] }[];
}) {
  const ignoreCalls: { root: string; lang: string | undefined; words: readonly string[] }[] = [];
  const addCalls: { root: string; lang: string | undefined; words: readonly string[] }[] = [];
  const catalog = opts?.catalog ?? [{ project: "/p/ta", vernacular: ["ta"] }];
  h.state.wordsByProject = opts?.wordsByProject ?? [
    { project: "/p/ta", words: ["w1", "w2", "w3"] },
  ];
  const subs: { dispose(): void }[] = [];
  const feature = register(
    { subscriptions: subs } as never,
    {
      editors: {} as never,
      search: {
        workspace: async () => ({
          files: [],
          omitted: { files: 0, oversize: 0, overTotal: 0 },
          uris: new Map([["a.md", uri("/ws/a.md")]]),
          code: undefined,
        }),
        isScanned: () => true,
      },
      languages: { sourcesResolver: async () => () => ({}) },
      catalog: async () => catalog,
      defaultProject: () => "/p/ta",
      engineFor: async () => ({ ok: false, error: { code: "x", message: "x" } }),
      loadedEngine: () => undefined,
      names: {
        label: (p: string) => (p === "/p/ta" ? "Tamil" : p === "/p/sw" ? "Swahili" : p),
        shared: (p: string) => p,
      },
      spell: {
        spellEngine: async () => ({
          dictionariesAvailable: false,
          classify: async (words: string[]) => {
            h.state.classifies.push([...words]);
            return {
              ok: true,
              value: {
                results: new Map(
                  words.map((w) => [w, { bucket: h.state.classifyMap.get(w) ?? "unknown" }]),
                ),
              },
            };
          },
        }),
        ignoredWords: async () => new Set(),
        ignoreWords: async (root: string, lang: string | undefined, words: readonly string[]) => {
          ignoreCalls.push({ root, lang, words });
          const ok = opts?.ignoreResult ? opts.ignoreResult(root, lang, words) : true;
          if (ok) {
            for (const w of words) {
              h.state.classifyMap.set(w, "ignored");
              h.state.ignoreListener?.(w);
            }
          }
          return ok;
        },
        addWords: async (root: string, lang: string | undefined, words: readonly string[]) => {
          addCalls.push({ root, lang, words });
          const ok = opts?.addResult ? opts.addResult(root, lang, words) : true;
          if (ok) {
            for (const w of words) {
              h.state.classifyMap.set(w, "accepted");
              h.state.ignoreListener?.(w);
            }
          }
          return ok;
        },
        onIgnoreChanged: (l: (w: string) => void) => {
          h.state.ignoreListener = l;
          return { dispose: () => {} };
        },
      },
      dictionaryTags: () => [],
      dictionaryFlag: () => false,
      engine: { epoch: () => 0, settled: () => Promise.resolve() },
      onProjectEvent: (l: (e: { kind: string; set: unknown }) => void) => {
        h.state.projectChangedListener = () =>
          l({
            kind: "opened",
            set: {
              entries: [],
              defaultCopy: undefined,
              defaultSource: undefined,
              catalog: [],
              sources: [],
            },
          });
        return { dispose() {} };
      },
      addRoots: async () => undefined,
      chosen: () => true,
      log: () => {},
    } as never,
  );
  h.state.visible = true;
  h.state.onVisibility?.({ visible: true });
  await vi.waitFor(() => expect(feature.controller.view().status).toBe("done"));
  h.state.classifies.length = 0;
  h.state.executed.length = 0;
  return {
    feature,
    ignoreCalls,
    addCalls,
    subs,
    run: (id: string, ...args: unknown[]) =>
      h.state.commands.get(id)?.(...args) as Promise<unknown>,
  };
}

describe("Words multi-select for Ignore Word and This word is fine (#570)", () => {
  beforeEach(() => {
    h.state.visible = false;
    h.state.onVisibility = undefined;
    h.state.commands.clear();
    h.state.executed.length = 0;
    h.state.infos.length = 0;
    h.state.warnings.length = 0;
    h.state.folders = [{ uri: { fsPath: "/ws" }, name: "ws" }];
    h.state.picks.length = 0;
    h.state.nextPick = undefined;
    h.state.ignoreListener = undefined;
    h.state.projectChangedListener = undefined;
    h.state.singleResult = true;
    h.state.classifies.length = 0;
    h.state.classifyMap.clear();
    h.state.wordsByProject = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the fast single-word path when one unknown row is clicked", async () => {
    const t = await setup();
    await t.run("vern.words.ignoreWord", wordNode("w1"));
    await t.run("vern.words.addWord", wordNode("w2"));
    expect(h.state.picks).toHaveLength(0);
    expect(h.state.executed).toEqual([
      { command: "vern.spell.ignoreWord", args: [uri("/ws/a.md"), "ta", "w1"] },
      { command: "vern.spell.addWord", args: [uri("/ws/a.md"), "ta", "w2"] },
    ]);
    expect(t.ignoreCalls).toEqual([]);
    expect(t.addCalls).toEqual([]);
  });

  it("notes left-out rows without opening a checklist when only one unknown row is eligible", async () => {
    const t = await setup();
    const w1 = wordNode("w1", "unknown");
    const acc = wordNode("done", "accepted");
    const grp = { kind: "group", project: "/p/ta", group: { key: "unknown", words: [] } };
    await t.run("vern.words.ignoreWord", w1, [w1, acc, grp]);
    expect(h.state.picks).toHaveLength(0);
    expect(h.state.executed).toEqual([
      { command: "vern.spell.ignoreWord", args: [uri("/ws/a.md"), "ta", "w1"] },
    ]);
    expect(h.state.infos).toEqual([
      'Vern: ignored "w1"; 2 selected rows not an unknown word, left out.',
    ]);
  });

  it("suppresses the left-out toast when writing a single row fails (#570)", async () => {
    const t = await setup();
    h.state.singleResult = false;
    const w1 = wordNode("w1", "unknown");
    const acc = wordNode("done", "accepted");
    await t.run("vern.words.ignoreWord", w1, [w1, acc]);
    await t.run("vern.words.addWord", w1, [w1, acc]);
    expect(h.state.infos).toEqual([]);
  });

  it("clears queued onIgnoreChanged words when project changes before the microtask runs (#570)", async () => {
    await setup();
    h.state.ignoreListener?.("w1");
    h.state.ignoreListener?.("w2");
    h.state.projectChangedListener?.();
    await new Promise((r) => setTimeout(r, 20));
    // Project change starts a fresh full scan and classifies all words, never a stale partial reclassify.
    expect(h.state.classifies).toHaveLength(1);
    expect([...(h.state.classifies[0] ?? [])].sort()).toEqual(["w1", "w2", "w3"]);
  });

  it("shows a pre-ticked checklist for multiple rows, unticks one, writes once, and coalesces reclassify", async () => {
    const t = await setup();
    const rows = [wordNode("w1"), wordNode("w2"), wordNode("w3")];
    let titleAfterUntick = "";
    h.state.nextPick = () => ({
      untick: ["w2"],
      onShown: (pick) => {
        expect(pick.canSelectMany).toBe(true);
        expect(pick.ignoreFocusOut).toBe(true);
        expect(pick.title).toBe("Vern: ignore 3 words");
        expect(pick.selectedItems.map((i) => i.label)).toEqual(["w1", "w2", "w3"]);
        const prevAccept = pick.onAccept;
        pick.onAccept = () => {
          titleAfterUntick = pick.title;
          prevAccept?.();
        };
      },
    });

    const outcome = await t.run("vern.words.ignoreWord", rows[0], rows);
    await vi.waitFor(() => expect(h.state.classifies).toHaveLength(1));
    expect(titleAfterUntick).toBe("Vern: ignore 2 words");
    expect(t.ignoreCalls).toEqual([{ root: "/ws", lang: "ta", words: ["w1", "w3"] }]);
    expect(outcome).toEqual({ written: 2, total: 2, failed: [] });
    expect(h.state.infos).toEqual(["Vern: ignored 2 words."]);
    // Both changed words were reclassified in one classify request.
    expect([...(h.state.classifies[0] ?? [])].sort()).toEqual(["w1", "w3"]);
  });

  it("writes nothing when cancelled or when every row is unticked", async () => {
    const t = await setup();
    const rows = [wordNode("w1"), wordNode("w2")];
    h.state.nextPick = () => ({ cancel: true });
    expect(await t.run("vern.words.addWord", rows[0], rows)).toBeUndefined();
    h.state.nextPick = () => ({ empty: true });
    expect(await t.run("vern.words.ignoreWord", rows[0], rows)).toBeUndefined();
    expect(t.addCalls).toEqual([]);
    expect(t.ignoreCalls).toEqual([]);
    expect(h.state.infos).toEqual([]);
  });

  it("filters mixed selections to unknown and undecided rows and notes left-out rows in the title", async () => {
    const t = await setup();
    const selection = [
      wordNode("w1", "unknown"),
      wordNode("w2", "undecided"),
      wordNode("ok", "accepted"),
      wordNode("ign", "ignored"),
      { kind: "group", project: "/p/ta", group: { key: "unknown", words: [] } },
    ];
    let title = "";
    h.state.nextPick = (pick) => ({
      onShown: () => {
        title = pick.title;
      },
    });
    const outcome = await t.run("vern.words.addWord", selection[0], selection);
    expect(title).toBe("Vern: mark 2 words as fine; 3 selected rows not an unknown word, left out");
    expect(t.addCalls).toEqual([{ root: "/ws", lang: "ta", words: ["w1", "w2"] }]);
    expect(outcome).toEqual({ written: 2, total: 2, failed: [] });
    expect(h.state.infos).toEqual(["Vern: marked 2 words as fine."]);
  });

  it("groups multi-project selections by language, labels projects, and reports partial failures", async () => {
    const t = await setup({
      catalog: [
        { project: "/p/ta", vernacular: ["ta"] },
        { project: "/p/sw", vernacular: ["sw"] },
      ],
      wordsByProject: [
        { project: "/p/ta", words: ["w1", "shared"] },
        { project: "/p/sw", words: ["shared"] },
      ],
      ignoreResult: (_root, lang) => lang !== "sw",
    });
    const selection = [
      wordNode("w1", "unknown", "/p/ta"),
      wordNode("shared", "unknown", "/p/ta"),
      wordNode("shared", "unknown", "/p/sw"),
    ];
    let descriptions: (string | undefined)[] = [];
    h.state.nextPick = (pick) => ({
      onShown: () => {
        descriptions = pick.items.map((i) => i.description);
      },
    });
    const outcome = await t.run("vern.words.ignoreWord", selection[0], selection);
    expect(descriptions).toEqual(["Tamil", "Tamil", "Swahili"]);
    expect(t.ignoreCalls).toEqual([
      { root: "/ws", lang: "ta", words: ["w1", "shared"] },
      { root: "/ws", lang: "sw", words: ["shared"] },
    ]);
    expect(outcome).toEqual({ written: 2, total: 3, failed: ["sw"] });
    expect(h.state.warnings).toEqual([
      "Vern: ignored 2 of 3 words. Could not update word list for: sw.",
    ]);
  });

  it("warns and skips the checklist when no workspace folder is open", async () => {
    const t = await setup();
    h.state.folders = undefined;
    const rows = [wordNode("w1"), wordNode("w2")];
    expect(await t.run("vern.words.addWord", rows[0], rows)).toBeUndefined();
    expect(await t.run("vern.words.ignoreWord", rows[0], rows)).toBeUndefined();
    expect(h.state.picks).toHaveLength(0);
    expect(h.state.warnings).toHaveLength(2);
    expect(h.state.warnings[0]).toContain("Open the folder");
    expect(h.state.warnings[1]).toContain("open a workspace folder");
  });
});
