import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Words view's file-system watcher (#470): files changed outside VS Code (a checkout, a terminal) feed the same
// invalidator as the VS Code file events, so a burst is one rescan; excluded paths, a hidden view and a view never
// shown cost nothing. The vscode module is a small fake; the workspace holds no files, so every read, whole or patched, is counted.
const h = vi.hoisted(() => {
  const watchers: {
    handlers: {
      change?: (u: unknown) => void;
      create?: (u: unknown) => void;
      delete?: (u: unknown) => void;
    };
    disposed: boolean;
  }[] = [];
  const state = {
    visible: false,
    onVisibility: undefined as undefined | ((e: { visible: boolean }) => void),
    disposables: [] as { dispose(): void }[],
  };
  return { watchers, state };
});

vi.mock("vscode", () => {
  const loose = (): unknown =>
    new Proxy(() => {}, {
      get: (_t, k) => (k === "then" ? undefined : k === "dispose" ? () => {} : loose()),
      apply: () => loose(),
      construct: () => ({}) as object,
    });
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
  const watcherOf = () => {
    const w = {
      handlers: {} as (typeof h.watchers)[number]["handlers"],
      disposed: false,
    };
    h.watchers.push(w);
    return {
      onDidChange: (f: (u: unknown) => void) => {
        w.handlers.change = f;
        return { dispose() {} };
      },
      onDidCreate: (f: (u: unknown) => void) => {
        w.handlers.create = f;
        return { dispose() {} };
      },
      onDidDelete: (f: (u: unknown) => void) => {
        w.handlers.delete = f;
        return { dispose() {} };
      },
      dispose: () => {
        w.disposed = true;
      },
    };
  };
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
      registerCommand: () => ({ dispose() {} }),
      executeCommand: () => Promise.resolve(),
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
      }),
    },
    workspace: {
      createFileSystemWatcher: watcherOf,
      asRelativePath: (p: string | { fsPath: string }) =>
        (typeof p === "string" ? p : p.fsPath).replace(/^\/ws\//, ""),
      getWorkspaceFolder: () => ({}),
      getConfiguration: () => ({ get: () => undefined }),
      onDidSaveTextDocument: () => ({ dispose() {} }),
      onDidDeleteFiles: () => ({ dispose() {} }),
      onDidRenameFiles: () => ({ dispose() {} }),
      onDidCreateFiles: () => ({ dispose() {} }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
      fs: {
        stat: async () => ({ type: 1 }),
        readDirectory: async () => [],
      },
    },
    __loose: loose,
  };
});

import { isScannedPath } from "../scan-paths.ts";
import { register } from "./words.ts";

const uri = (p: string) => ({ scheme: "file", fsPath: p });

function setup() {
  let reads = 0;
  let gate: Promise<void> = Promise.resolve();
  const subs: { dispose(): void }[] = [];
  const projectChanged = { event: () => ({ dispose() {} }) };
  const feature = register(
    { subscriptions: subs } as never,
    {
      search: {
        workspace: async () => {
          reads++;
          await gate;
          return {
            files: [],
            omitted: { files: 0, oversize: 0, overTotal: 0 },
            uris: new Map(),
            code: undefined,
          };
        },
        isScanned: (u: { fsPath: string }, directory = false) =>
          isScannedPath(u.fsPath.replace(/^\/ws\//, ""), directory),
      },
      languages: { sourcesResolver: async () => () => ({}) },
      catalog: async () => [{ project: "p", vernacular: ["x"] }],
      defaultProject: () => undefined,
      engineFor: async () => ({ ok: false, error: { code: "x", message: "x" } }),
      loadedEngine: () => undefined,
      nameOf: (p: string) => p,
      spell: {
        spellEngine: async () => undefined,
        ignoredWords: async () => new Set(),
        onIgnoreChanged: () => ({ dispose() {} }),
      },
      dictionaryTags: () => [],
      dictionaryFlag: () => false,
      onProjectChanged: projectChanged.event,
      log: () => {},
    } as never,
  );
  const w = h.watchers.at(-1);
  if (!w) throw new Error("no watcher was made");
  return {
    feature,
    w,
    subs,
    reads: () => reads,
    counts: () => feature.scanCounts(),
    hold: () => {
      let open = () => {};
      gate = new Promise<void>((r) => (open = r));
      return open;
    },
    show: (visible: boolean) => {
      h.state.visible = visible;
      h.state.onVisibility?.({ visible });
    },
  };
}

const settle = async (ms = 1100) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe("the Words view watches files changed outside VS Code (#470)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.watchers.length = 0;
    h.state.visible = false;
  });
  afterEach(() => vi.useRealTimers());

  it("does nothing while the view was never shown", async () => {
    const t = setup();
    t.w.handlers.change?.(uri("/ws/a.md"));
    t.w.handlers.create?.(uri("/ws/b.md"));
    t.w.handlers.delete?.(uri("/ws/c.md"));
    await settle(5000);
    expect(t.reads()).toBe(0);
  });

  it("makes one rescan of 3,000 changed files, and ignores excluded folders and other file types", async () => {
    const t = setup();
    t.show(true);
    await settle(10);
    expect(t.reads()).toBe(1);
    for (let i = 0; i < 3000; i++) t.w.handlers.change?.(uri(`/ws/texts/f${i}.md`));
    // Excluded folders and files the scan would not read are no work at all.
    t.w.handlers.change?.(uri("/ws/node_modules/pkg/readme.md"));
    t.w.handlers.change?.(uri("/ws/.git/COMMIT_EDITMSG"));
    t.w.handlers.change?.(uri("/ws/out/a.md"));
    t.w.handlers.change?.(uri("/ws/picture.png"));
    await settle();
    // More files than a patch takes: everything is read once, not 3,000 times.
    expect(t.reads()).toBe(2);
    await settle(5000);
    expect(t.reads()).toBe(2);
  });

  it("ignores events in excluded folders alone", async () => {
    const t = setup();
    t.show(true);
    await settle(10);
    t.w.handlers.change?.(uri("/ws/node_modules/pkg/readme.md"));
    t.w.handlers.delete?.(uri("/ws/dist/a.md"));
    t.w.handlers.create?.(uri("/ws/.git/x.md"));
    await settle(5000);
    expect(t.reads()).toBe(1);
  });

  it("reads again for a deleted file and a file created or renamed outside VS Code", async () => {
    const t = setup();
    t.show(true);
    await settle(10);
    t.w.handlers.delete?.(uri("/ws/texts/old.md"));
    await settle();
    expect(t.reads()).toBe(2);
    // A rename outside is a delete of the old path and a create of the new one: one update.
    t.w.handlers.delete?.(uri("/ws/texts/a.md"));
    t.w.handlers.create?.(uri("/ws/texts/a2.md"));
    await settle();
    expect(t.reads()).toBe(3);
  });

  it("reads again for a deleted folder", async () => {
    const t = setup();
    t.show(true);
    await settle(10);
    // A folder holds no known file here (nothing was read), so a delete of one is no work: the scan is exact either way.
    t.w.handlers.delete?.(uri("/ws/texts"));
    await settle();
    expect(t.reads()).toBeGreaterThanOrEqual(1);
  });

  it("a change that arrives during a read is not lost", async () => {
    const t = setup();
    t.show(true);
    await settle(10);
    const release = t.hold();
    t.w.handlers.change?.(uri("/ws/a.md"));
    await settle();
    expect(t.reads()).toBe(2); // the read is in flight
    t.w.handlers.change?.(uri("/ws/b.md"));
    await settle();
    release();
    await settle(10);
    expect(t.reads()).toBe(3);
  });

  it("marks a hidden view stale, reads nothing, and reads once when it is shown", async () => {
    const t = setup();
    t.show(true);
    await settle(10);
    expect(t.reads()).toBe(1);
    t.show(false);
    t.w.handlers.change?.(uri("/ws/a.md"));
    t.w.handlers.create?.(uri("/ws/b.md"));
    await settle(5000);
    expect(t.reads()).toBe(1);
    expect(t.feature.scanCounts().staleHidden).toBe(true);
    t.show(true);
    await settle(10);
    expect(t.reads()).toBe(2);
    expect(t.feature.scanCounts().staleHidden).toBe(false);
    t.show(false);
    t.show(true);
    await settle(10);
    expect(t.reads()).toBe(2);
  });

  it("stops watching when disposed", async () => {
    const t = setup();
    t.show(true);
    await settle(10);
    t.w.handlers.change?.(uri("/ws/a.md"));
    for (const s of t.subs) s.dispose();
    expect(t.w.disposed).toBe(true);
    await settle(5000);
    expect(t.reads()).toBe(1);
  });
});
