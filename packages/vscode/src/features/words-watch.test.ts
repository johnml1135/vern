import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Words view's file-system watcher (#470): files changed outside VS Code (a checkout, a terminal) feed the same
// invalidator as the VS Code file events, so a burst is one rescan; excluded paths, a hidden view and a view never
// shown cost nothing. The vscode module is a small fake; the workspace holds no files, so every read, whole or patched, is counted.
const h = vi.hoisted(() => {
  const watchers: {
    glob: unknown;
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
    dirs: new Set<string>(),
    /** How often the tree was told to draw again. */
    drawn: 0,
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
  const watcherOf = (glob: unknown) => {
    const w = {
      glob,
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
      createTreeView: (
        _id: string,
        o: { treeDataProvider: { onDidChangeTreeData(l: () => void): unknown } },
      ) => ({
        _drawing: o.treeDataProvider.onDidChangeTreeData(() => h.state.drawn++),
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
      onDidCloseTextDocument: () => ({ dispose() {} }),
      onDidChangeTextDocument: () => ({ dispose() {} }),
      onDidDeleteFiles: () => ({ dispose() {} }),
      onDidRenameFiles: () => ({ dispose() {} }),
      onDidCreateFiles: () => ({ dispose() {} }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
      fs: {
        stat: async (u: { fsPath: string }) => ({ type: h.state.dirs.has(u.fsPath) ? 2 : 1 }),
        readDirectory: async () => [],
      },
    },
    __loose: loose,
  };
});

// The engine's reader is the one thing replaced: what a read finds is decided here, per call.
const wf = vi.hoisted(() => ({
  calls: 0,
  /** Runs inside each read: a test moves the engine epoch here to simulate a restart under the read. */
  during: undefined as undefined | (() => void),
  unreadable: [] as string[],
  /** Words the next read finds, all of project "p". */
  words: [] as string[],
  /** The bucket PanGloss answers for every word, and how often it was asked. */
  bucket: "accepted",
  classifies: 0,
  /** Whether the signal of the latest read was already aborted when the reader got it. */
  aborted: false,
}));
vi.mock("@vern/engine", async (orig) => ({
  ...(await orig<typeof import("@vern/engine")>()),
  workspaceWordforms: async (_files: unknown, o: { signal?: AbortSignal }) => {
    wf.calls++;
    wf.aborted = o.signal?.aborted === true;
    wf.during?.();
    return {
      ok: true,
      value: {
        groups: wf.words.length
          ? [
              {
                project: "p",
                wordforms: new Map(
                  wf.words.map((w) => [w, { count: 1, perFile: new Map([["a.md", 1]]) }]),
                ),
              },
            ]
          : [],
        skipped: [],
        readErrors: wf.unreadable.map((path) => ({ path, message: "word segmentation failed" })),
        truncated: 0,
        unrouted: new Map(),
        filesRead: new Set(["a.md", "b.md", ...wf.unreadable]),
        filesOmitted: 0,
      },
    };
  },
}));

import { openSetChanges } from "../grammar-catalog.ts";
import { ProjectNames } from "../project-names.ts";
import { isScannedPath } from "../scan-paths.ts";
import { generateWordReport } from "../word-report.ts";
import { register } from "./words.ts";

const uri = (p: string) => ({ scheme: "file", fsPath: p });

function setup(
  opts: {
    watch?: boolean;
    files?: Iterable<string>;
    names?: ProjectNames;
    /** PanGloss cannot be started. */
    noEngine?: boolean;
  } = {},
) {
  const log: string[] = [];
  let reads = 0;
  const files = new Set(opts.files);
  const chosen = { now: true };
  const engine = { epoch: 0, gate: Promise.resolve() };
  let gate: Promise<void> = Promise.resolve();
  const subs: { dispose(): void }[] = [];
  const projectChanged = { event: () => ({ dispose() {} }) };
  let grammars: () => void = () => {};
  const catalog = { now: [{ project: "p", vernacular: ["x"] }] };
  const changed = openSetChanges();
  const indexes = new Map<string, object>();
  let events = 0;
  const announce = () => {
    const open = catalog.now.map((c) => {
      const index = indexes.get(c.project) ?? {};
      indexes.set(c.project, index);
      return { index };
    });
    if (!changed(open)) return;
    events++;
    grammars();
  };
  const feature = register(
    { subscriptions: subs } as never,
    {
      search: {
        workspace: async (_signal: AbortSignal, only?: ReadonlySet<string>) => {
          reads++;
          const entries = [...files]
            .filter((p) => !only || only.has(p))
            .map((p) => [p.replace(/^\/ws\//, ""), uri(p)] as const);
          await gate;
          return {
            files: [],
            omitted: { files: 0, oversize: 0, overTotal: 0 },
            uris: new Map(entries),
            code: undefined,
          };
        },
        isScanned: (u: { fsPath: string }, directory = false) =>
          isScannedPath(u.fsPath.replace(/^\/ws\//, ""), directory),
      },
      languages: { sourcesResolver: async () => () => ({}) },
      // Reading the catalog may sync the projects and announce it, as a search or a picker does.
      catalog: async () => {
        announce();
        return catalog.now;
      },
      onGrammarsChanged: (l: () => void) => {
        grammars = l;
        return { dispose() {} };
      },
      defaultProject: () => undefined,
      engineFor: async () => ({ ok: false, error: { code: "x", message: "x" } }),
      loadedEngine: () => ({ state: { kind: "ready", grammar: { grammarId: "g1" } } }),
      names: opts.names ?? { label: (p: string) => p, shared: (p: string) => p },
      spell: {
        spellEngine: async () =>
          opts.noEngine
            ? undefined
            : {
                dictionariesAvailable: false,
                classify: async (words: string[]) => {
                  wf.classifies++;
                  return {
                    ok: true,
                    value: { results: new Map(words.map((w) => [w, { bucket: wf.bucket }])) },
                  };
                },
              },
        ignoredWords: async () => new Set(),
        onIgnoreChanged: () => ({ dispose() {} }),
      },
      dictionaryTags: () => [],
      dictionaryFlag: () => false,
      engine: { epoch: () => engine.epoch, settled: () => engine.gate },
      onProjectChanged: projectChanged.event,
      chosen: () => chosen.now,
      log: (line: string) => void log.push(line),
    } as never,
  );
  const watch = opts.watch ?? true;
  const watching = watch ? feature.watchFiles() : undefined;
  const w = h.watchers.at(-1) as (typeof h.watchers)[number];
  return {
    feature,
    log,
    /** The catalog is as it was, but `vern.grammarProjects` was synced. */
    grammarsSynced: () => grammars(),
    files,
    chosen,
    w,
    engine,
    watching,
    subs,
    reads: () => reads,
    /** The open grammars are now these projects; the event fires, as `grammarsChanged` does. */
    openGrammars: (...projects: string[]) => {
      catalog.now = projects.map((project) => ({ project, vernacular: [project] }));
      announce();
    },
    events: () => events,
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
    h.state.dirs.clear();
    wf.calls = 0;
    wf.during = undefined;
    wf.unreadable = [];
    wf.words = [];
    wf.bucket = "accepted";
    wf.classifies = 0;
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

  it("reads nothing while no project is chosen, and nothing again once the project is closed (#494)", async () => {
    const t = setup();
    t.show(true);
    await settle(10);
    expect(t.reads()).toBe(1);
    // Closing: the watching set is disposed, no project is chosen, the view is shown still.
    t.chosen.now = false;
    t.watching?.dispose();
    expect(t.feature.controller.view().status).toBe("idle");
    t.show(false);
    t.show(true);
    await settle(5000);
    expect(t.reads()).toBe(1);
    expect(t.feature.controller.view().status).toBe("idle");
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

  it("reads everything again once for a new folder, empty or not, with folders inside it", async () => {
    const t = setup();
    t.show(true);
    await settle(10);
    expect(t.reads()).toBe(1);
    // A folder copied in, or `mkdir -p a/x/y` with a file: only the outer folder raises an event.
    h.state.dirs.add("/ws/copied");
    t.w.handlers.create?.(uri("/ws/copied"));
    await settle();
    expect(t.reads()).toBe(2);
    expect(t.counts()).toMatchObject({ full: 2, patched: 0 });
    // An empty one too, and a new file is a patch of its own, not a folder.
    h.state.dirs.add("/ws/empty");
    t.w.handlers.create?.(uri("/ws/empty"));
    await settle();
    expect(t.reads()).toBe(3);
  });

  it("does not read for a new folder under node_modules or .git", async () => {
    const t = setup();
    t.show(true);
    await settle(10);
    h.state.dirs.add("/ws/node_modules/pkg");
    h.state.dirs.add("/ws/.git/hooks");
    t.w.handlers.create?.(uri("/ws/node_modules/pkg"));
    t.w.handlers.create?.(uri("/ws/.git/hooks"));
    await settle(5000);
    expect(t.reads()).toBe(1);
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

  it("reads again for a deleted known file and a file created or renamed outside VS Code", async () => {
    const t = setup({ files: ["/ws/texts/old.md", "/ws/texts/a.md"] });
    t.show(true);
    await settle(10);
    t.files.delete("/ws/texts/old.md");
    t.w.handlers.delete?.(uri("/ws/texts/old.md"));
    await settle();
    expect(t.reads()).toBe(2);
    // A rename outside is a delete of the old path and a create of the new one: one update.
    t.files.delete("/ws/texts/a.md");
    t.files.add("/ws/texts/a2.md");
    t.w.handlers.delete?.(uri("/ws/texts/a.md"));
    t.w.handlers.create?.(uri("/ws/texts/a2.md"));
    await settle();
    expect(t.reads()).toBe(3);
  });

  const rootsOf = () => h.watchers.find((x) => x.glob === "**/.pangloss/roots.*.json");
  const bucketOf = (t: ReturnType<typeof setup>) =>
    t.feature.controller.verdictOf("p", "kata")?.bucket;
  async function shown() {
    wf.words = ["kata"];
    const t = setup({ files: ["/ws/a.md"] });
    t.show(true);
    await settle(10);
    expect(bucketOf(t)).toBe("accepted");
    expect([t.reads(), wf.classifies]).toEqual([1, 1]);
    wf.bucket = "not-accepted";
    return t;
  }

  it("classifies again, reading no file, when a roots file changes (vern#565)", async () => {
    const t = await shown();
    let classifies = 1;
    for (const event of ["create", "change", "delete"] as const) {
      wf.bucket = event;
      // A burst is one update.
      for (let i = 0; i < 5; i++) rootsOf()?.handlers[event]?.(uri("/ws/.pangloss/roots.ta.json"));
      await settle();
      expect(bucketOf(t)).toBe(event);
      expect([t.reads(), wf.classifies]).toEqual([1, ++classifies]);
    }
    // The scan's own watcher does nothing with it.
    t.w.handlers.change?.(uri("/ws/.pangloss/roots.ta.json"));
    await settle(5000);
    expect([t.reads(), wf.classifies]).toEqual([1, classifies]);
  });

  it.each(["delete", "create"] as const)(
    "classifies again, reading no file, on a %s of the whole .pangloss folder",
    async (event) => {
      const t = await shown();
      h.state.dirs.add("/ws/.pangloss");
      t.w.handlers[event]?.(uri("/ws/.pangloss"));
      await settle();
      expect(bucketOf(t)).toBe("not-accepted");
      expect([t.reads(), wf.classifies]).toEqual([1, 2]);
    },
  );

  it("classifies again only when shown, reading no file, after roots change while hidden", async () => {
    const t = await shown();
    t.show(false);
    rootsOf()?.handlers.change?.(uri("/ws/.pangloss/roots.ta.json"));
    await settle(5000);
    expect([t.reads(), wf.classifies]).toEqual([1, 1]);
    expect(t.feature.controller.view().status).toBe("idle");
    t.show(true);
    await settle(10);
    expect(bucketOf(t)).toBe("not-accepted");
    expect([t.reads(), wf.classifies]).toEqual([1, 2]);
  });

  it("keeps a read in flight when roots change, and classifies it once", async () => {
    wf.words = ["kata"];
    const t = setup({ files: ["/ws/a.md"] });
    const release = t.hold();
    t.show(true);
    await settle(10);
    wf.aborted = false;
    rootsOf()?.handlers.change?.(uri("/ws/.pangloss/roots.ta.json"));
    await settle();
    release();
    await settle(10);
    expect(wf.aborted).toBe(false);
    expect(bucketOf(t)).toBe("accepted");
    expect([t.reads(), wf.classifies]).toEqual([1, 1]);
  });

  it("reads the changed file and classifies every word again when a file and roots change together", async () => {
    const t = await shown();
    t.w.handlers.change?.(uri("/ws/a.md"));
    rootsOf()?.handlers.change?.(uri("/ws/.pangloss/roots.ta.json"));
    await settle();
    expect(bucketOf(t)).toBe("not-accepted");
    expect(t.counts()).toMatchObject({ full: 1, patched: 1 });
  });

  it("ignores a deleted file or folder not in the last scan when idle", async () => {
    const t = setup({ files: ["/ws/a.md"] });
    t.show(true);
    await settle(10);
    expect(t.counts()).toMatchObject({ full: 1, patched: 0 });
    t.w.handlers.delete?.(uri("/ws/unknown.md"));
    t.w.handlers.delete?.(uri("/ws/empty-dir"));
    expect(t.counts().settled).toBe(true);
    await settle(5000);
    expect(t.counts()).toMatchObject({ full: 1, patched: 0 });
  });

  it("defers deletes while a read is in flight: touches newly scanned files/folders without aborting on non-text/unknown deletes", async () => {
    const t = setup({ files: ["/ws/a.md", "/ws/fresh.md"] });
    const release = t.hold();
    t.show(true);
    await settle(10);
    expect(t.reads()).toBe(1); // the initial read is in flight; `uris` is not settled yet
    t.files.delete("/ws/fresh.md");
    t.w.handlers.delete?.(uri("/ws/fresh.md"));
    expect(t.counts().settled).toBe(false);
    release();
    await settle();
    expect(t.counts()).toMatchObject({ full: 1, patched: 1, settled: true });

    // A folder deleted while a patched read is in flight removes its newly scanned file once `uris` commits.
    const release2 = t.hold();
    t.files.add("/ws/texts/new.md");
    t.w.handlers.create?.(uri("/ws/texts/new.md"));
    await settle();
    expect(t.reads()).toBe(3); // patched read is in flight
    t.files.delete("/ws/texts/new.md");
    t.w.handlers.delete?.(uri("/ws/texts"));
    release2();
    await settle();
    expect(t.counts()).toMatchObject({ full: 1, patched: 3, settled: true });

    // Deleting a non-text file, excluded file, or unknown folder while a read is in flight does not abort or rescan.
    wf.aborted = false;
    const release3 = t.hold();
    t.w.handlers.change?.(uri("/ws/a.md"));
    await settle();
    expect(t.reads()).toBe(5);
    t.w.handlers.delete?.(uri("/ws/picture.png"));
    t.w.handlers.delete?.(uri("/ws/node_modules/wv470/x.md"));
    t.w.handlers.delete?.(uri("/ws/unknown-dir"));
    release3();
    await settle(10);
    expect(wf.aborted).toBe(false);
    expect(t.counts().settled).toBe(true);
    await settle(5000);
    expect(t.counts()).toMatchObject({ full: 1, patched: 4, settled: true });
  });

  it("reports settled false while another consumer has a shared scan in flight", async () => {
    const t = setup({ files: ["/ws/a.md"] });
    t.show(true);
    await settle(10);
    expect(t.counts().settled).toBe(true);
    const root = t.feature.createController(() => {});
    const release = t.hold();
    const pending = root.refresh();
    expect(t.feature.controller.view().status).toBe("done");
    expect(t.counts().settled).toBe(false);
    release();
    await pending;
    expect(t.counts().settled).toBe(true);
  });

  it("does not schedule an extra patched scan for a trailing child delete after a deleted folder scan finishes", async () => {
    const many = Array.from({ length: 30 }, (_, i) => `/ws/sub/f${i}.md`);
    const t = setup({ files: ["/ws/a.md", ...many] });
    t.show(true);
    await settle(10);
    expect(t.counts()).toMatchObject({ full: 1, patched: 0 });
    for (const p of many) t.files.delete(p);
    t.w.handlers.delete?.(uri("/ws/sub"));
    await settle();
    expect(t.counts()).toMatchObject({ full: 2, patched: 0 });
    // Trailing child delete arrives after the full scan already dropped `/ws/sub/*` from `known()`.
    t.w.handlers.delete?.(uri("/ws/sub/f0.md"));
    expect(t.counts().settled).toBe(true);
    await settle(5000);
    expect(t.counts()).toMatchObject({ full: 2, patched: 0 });

    // Small folder (1 file) deleted by `onDidDelete(sub)` followed by trailing `onDidDelete(sub/d.md)`: 1 patch, never 2.
    const t2 = setup({ files: ["/ws/a.md", "/ws/small/d.md"] });
    t2.show(true);
    await settle(10);
    t2.files.delete("/ws/small/d.md");
    t2.w.handlers.delete?.(uri("/ws/small"));
    await settle();
    expect(t2.counts()).toMatchObject({ full: 1, patched: 1 });
    t2.w.handlers.delete?.(uri("/ws/small/d.md"));
    expect(t2.counts().settled).toBe(true);
    await settle(5000);
    expect(t2.counts()).toMatchObject({ full: 1, patched: 1 });
  });

  it("does not arm the invalidator or increment scans for excluded folders and non-text files", async () => {
    const t = setup({ files: ["/ws/a.md"] });
    t.show(true);
    await settle(10);
    expect(t.counts()).toMatchObject({ full: 1, patched: 0 });
    for (const p of [
      "/ws/node_modules/wv470/x.md",
      "/ws/node_modules/wv470",
      "/ws/picture.png",
      "/ws/.git/COMMIT_EDITMSG",
      "/ws/out/a.md",
    ]) {
      h.state.dirs.add("/ws/node_modules/wv470");
      t.w.handlers.create?.(uri(p));
      t.w.handlers.change?.(uri(p));
      t.w.handlers.delete?.(uri(p));
      await Promise.resolve();
      expect(t.counts().settled).toBe(true);
    }
    await settle(5000);
    expect(t.counts()).toMatchObject({ full: 1, patched: 0 });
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
    // Out-of-date words are not left on show: the view says it is not read until it is shown again.
    expect(t.feature.controller.view().status).toBe("idle");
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
    t.watching?.dispose();
    for (const s of t.subs) s.dispose();
    expect(t.w.disposed).toBe(true);
    await settle(5000);
    expect(t.reads()).toBe(1);
  });

  it("stops the read in flight and reads nothing more when the project is lost", async () => {
    const t = setup();
    t.show(true);
    await settle(10);
    const release = t.hold();
    t.w.handlers.change?.(uri("/ws/a.md"));
    await settle();
    expect(t.reads()).toBe(2); // a read is in flight
    wf.aborted = false;
    t.watching?.dispose(); // the project is lost
    release();
    await settle(10);
    expect(wf.aborted).toBe(true); // the read in flight was stopped
    t.w.handlers.change?.(uri("/ws/b.md"));
    await settle(5000);
    expect(t.reads()).toBe(2);
    expect(t.feature.controller.view().status).toBe("idle");
  });

  it("watches only while a project is chosen: not before, from the choice, not after it is lost", async () => {
    const t = setup({ watch: false });
    expect(h.watchers.length).toBe(0); // no project: no watcher
    const watching = t.feature.watchFiles(); // a project is chosen
    expect(h.watchers.map((w) => w.disposed)).toEqual([false, false]); // files, and roots
    watching.dispose(); // the project is lost
    expect(h.watchers.map((w) => w.disposed)).toEqual([true, true]);
  });

  it("reads everything again at the first read after a start, since files changed while nothing watched", async () => {
    const t = setup({ watch: false });
    t.show(true);
    await settle(10);
    expect(t.counts().full).toBe(1);
    t.feature.watchFiles(); // the project was lost and chosen again
    await settle(10);
    expect(t.counts()).toMatchObject({ full: 2, patched: 0 });
  });

  it("does not read while PanGloss is restarting, and reads when it has settled", async () => {
    const t = setup();
    let open = () => {};
    t.engine.gate = new Promise<void>((r) => (open = r));
    t.show(true);
    await settle(10);
    expect(wf.calls).toBe(0);
    open();
    await settle(10);
    expect(wf.calls).toBe(1);
  });

  it("drops a read that a PanGloss restart cut across and reads again", async () => {
    const t = setup();
    let restarted = false;
    wf.during = () => {
      if (restarted) return;
      restarted = true;
      t.engine.epoch++;
    };
    t.show(true);
    await settle(10);
    wf.during = undefined;
    expect(wf.calls).toBe(2);
    expect(t.feature.controller.view().status).toBe("done");
  });

  it("says it could not read when PanGloss never stops restarting", async () => {
    const t = setup();
    wf.during = () => {
      t.engine.epoch++;
    };
    t.show(true);
    await settle(10);
    expect(wf.calls).toBe(3);
    wf.during = undefined;
    const v = t.feature.controller.view();
    expect(v.error).toContain("Reading again once it has settled");
    expect(v.errorCode).toBe("engine_restarting");
    // PanGloss is steady again: the view reads by itself, without a click on Refresh.
    wf.calls = 0;
    await settle(1500);
    expect(wf.calls).toBe(1);
    expect(t.feature.controller.view().status).toBe("done");
    expect(t.feature.controller.view().error).toBeUndefined();
  });

  it("says how many files could not be read, and never calls the scan complete", async () => {
    wf.unreadable = ["b.md"];
    const t = setup();
    t.show(true);
    await settle(10);
    const v = t.feature.controller.view();
    expect(v.unreadable).toBe(1);
    expect(v.coverage?.files).toEqual({ searched: 1, total: 2 });
    expect(t.feature.message()).toContain("1 file could not be read. Click Refresh to try again.");
    expect(t.feature.message()).toContain("Partial");
  });
});

describe("the Words view follows the open grammars (#613)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.state.visible = false;
    wf.words = [];
  });
  afterEach(() => vi.useRealTimers());

  it("reads again once when a project is added or removed, and not when the event changes nothing", async () => {
    const t = setup({ watch: false });
    t.show(true);
    await settle(10);
    expect(t.reads()).toBe(1);
    t.openGrammars("p", "q");
    t.openGrammars("p", "q");
    await settle(10);
    expect(t.reads()).toBe(2);
    t.openGrammars("p", "q");
    await settle(10);
    expect(t.reads()).toBe(2);
    t.openGrammars("p");
    await settle(10);
    expect(t.reads()).toBe(3);
  });

  it("stops after one change, though reading the catalog syncs and may announce", async () => {
    const t = setup({ watch: false });
    t.show(true);
    await settle(10);
    const before = t.events();
    t.openGrammars("p", "q");
    await settle(5000);
    expect([t.reads(), t.events() - before]).toEqual([2, 1]);
  });

  it("drops a scan that is running when a project is added: its grouping is never shown", async () => {
    wf.words = ["old"];
    const t = setup({ watch: false, files: ["/ws/a.md"] });
    const open = t.hold();
    t.show(true);
    await settle(10);
    t.openGrammars("p", "q");
    await settle(10);
    wf.words = ["new"];
    open();
    await settle(10);
    const words = t.feature.controller
      .view()
      .languages.flatMap((l) => l.groups.flatMap((g) => g.words.map((w) => w.word)));
    expect(words).toEqual(["new"]);
  });

  it("starts no read when closing the project lets the added ones go", async () => {
    const t = setup();
    t.show(true);
    await settle(10);
    t.chosen.now = false;
    t.watching?.dispose();
    t.openGrammars();
    await settle(5000);
    expect(t.reads()).toBe(1);
    expect(t.feature.controller.view().status).toBe("idle");
  });

  it("reads nothing for a view never shown, and only when shown for a hidden one", async () => {
    const t = setup({ watch: false });
    t.openGrammars("p", "q");
    await settle(10);
    expect(t.reads()).toBe(0);
    t.show(true);
    await settle(10);
    t.show(false);
    t.openGrammars("p");
    await settle(10);
    expect(t.reads()).toBe(1);
    t.show(true);
    await settle(10);
    expect(t.reads()).toBe(2);
  });
});

describe("the Words view and the Word Report name projects of one file name (#677)", () => {
  const ana = { source: "/home/ana/tam/tam.fwdata", copy: "p" };
  const ben = { source: "/home/ben/tam/tam.fwdata", copy: "q" };

  beforeEach(() => {
    vi.useFakeTimers();
    h.state.visible = false;
    wf.during = undefined;
    wf.unreadable = [];
    wf.words = ["mtoto"];
    wf.bucket = "accepted";
  });
  afterEach(() => vi.useRealTimers());

  it("names the groups on screen, and draws them again when a second of the name is added", async () => {
    let open = [ana];
    const t = setup({ names: new ProjectNames(() => open) });
    t.show(true);
    await settle(10);
    const labels = () => t.feature.controller.view().languages.map((l) => l.label);
    expect(labels()).toEqual(["tam"]);
    open = [ana, ben];
    const drawn = h.state.drawn;
    t.grammarsSynced();
    expect(h.state.drawn).toBeGreaterThan(drawn);
    expect(labels()).toEqual(["tam (/home/ana/tam)"]);
  });

  it("puts no whole path in a report or its counts", async () => {
    const t = setup({ names: new ProjectNames(() => [ana, ben]) });
    t.openGrammars("p", "q");
    const report = await generateWordReport({
      scope: "workspace",
      signal: new AbortController().signal,
      controllerFor: (changed) => t.feature.reportController({ kind: "workspace" }, changed),
      provenance: () => t.feature.provenance(),
    });
    if (!report.ok) throw new Error(report.error.message);
    const { markdown, countsTsv } = report.value;
    // The heading of the language, and the grammar in the provenance.
    expect(markdown).toContain("### tam (tam) 1");
    expect(markdown).toMatch(/tam \(tam\) 2\b/);
    expect(`${markdown}${countsTsv}`).not.toContain("/home/");
  });

  it("logs a PanGloss that will not start without the whole path", async () => {
    const t = setup({ names: new ProjectNames(() => [ana, ben]), noEngine: true });
    t.show(true);
    await settle(10);
    expect(t.log.join("\n")).toContain("no engine for tam (tam) 1");
    expect(t.log.join("\n")).not.toContain("/home/");
  });
});
