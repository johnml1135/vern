import { basename } from "node:path";
import type { Result, WorkspaceOutcome } from "@vern/engine";
import type { SearchState } from "@vern/ui/host";
import { describe, expect, it, vi } from "vitest";

// Search follows the open project (#644). The vscode module and the search itself are fakes: what is under test is
// what the view is told and answered when the project is picked, switched, closed or reloaded.
const h = vi.hoisted(() => ({
  handlers: undefined as undefined | Record<string, (p?: unknown) => unknown>,
  provider: undefined as undefined | { resolveWebviewView(v: unknown): void },
  runs: [] as ((r: Result<unknown>) => void)[],
  commands: {} as Record<string, () => Promise<unknown>>,
  prefill: undefined as string | undefined,
}));

vi.mock("vscode", () => {
  const off = () => ({ dispose() {} });
  return {
    window: {
      registerWebviewViewProvider: (_id: string, p: typeof h.provider) => {
        h.provider = p;
        return off();
      },
      withProgress: (_o: unknown, task: (p: unknown, t: unknown) => unknown) =>
        task({ report() {} }, { onCancellationRequested: off }),
      tabGroups: { onDidChangeTabs: off },
      showInputBox: async (o: { value: string }) => {
        h.prefill = o.value;
        return undefined;
      },
    },
    languages: {
      createDiagnosticCollection: () => ({ clear() {}, delete() {}, set() {}, dispose() {} }),
    },
    commands: {
      registerCommand: (id: string, run: () => Promise<unknown>) => {
        h.commands[id] = run;
        return off();
      },
    },
    workspace: {
      onDidChangeConfiguration: off,
      onDidChangeTextDocument: off,
      onDidCloseTextDocument: off,
      getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
      textDocuments: [],
      workspaceFolders: [],
    },
    ProgressLocation: { Notification: 15 },
  };
});
vi.mock("../webview-panel.ts", () => ({
  pageRoot: () => "",
  wirePage: (_c: unknown, _w: unknown, page: { handlers: typeof h.handlers }) => {
    h.handlers = page.handlers;
  },
}));
vi.mock("../code-extractors.ts", () => ({ loadCodeExtractors: () => ({}) }));
vi.mock("@vern/engine", async (original) => ({
  ...(await original<typeof import("@vern/engine")>()),
  searchMostFrequent: () =>
    new Promise((resolve) => {
      h.runs.push(resolve);
    }),
}));

import type { ProjectEvent } from "../project-registry.ts";
import { register } from "./search.ts";

const outcome = {
  hits: [],
  counts: { confirmed: 1 },
  problemFiles: [],
} as unknown as WorkspaceOutcome;
const found: Result<WorkspaceOutcome> = { ok: true, value: outcome };
const tam = { sourcePath: "/fw/tam/tam.fwdata", cachedPath: "/cache/tam-1/tam.fwdata" };
const swh = { sourcePath: "/fw/swh/swh.fwdata", cachedPath: "/cache/swh-1/swh.fwdata" };

function setup(
  opts: {
    restored?: Promise<unknown>;
    before?: boolean;
    routing?: () => Promise<undefined>;
    ensureSearch?: () => Promise<void>;
    ensureEngine?: () => Promise<Result<unknown>>;
    readyEngine?: () => unknown;
    index?: unknown;
  } = {},
) {
  h.runs.length = 0;
  const open: { project: typeof tam | undefined } = { project: opts.before ? undefined : tam };
  /** The added projects, by source file. */
  const extras: { now: string[] } = { now: [] };
  let projectEvent = (_e: ProjectEvent) => {};
  const setOf = () => {
    const sources = [...(open.project ? [open.project.sourcePath] : []), ...extras.now];
    return {
      entries: [],
      defaultCopy: open.project?.cachedPath,
      defaultSource: open.project?.sourcePath,
      catalog: [],
      sources,
    };
  };
  const posted: unknown[] = [];
  const memento = new Map<string, unknown>();
  const feature = register(
    {
      subscriptions: [],
      extensionPath: "",
      workspaceState: {
        get: (key: string, or?: unknown) => memento.get(key) ?? or,
        update: async (key: string, value: unknown) => void memento.set(key, value),
      },
    } as never,
    {
      editors: {} as never,
      ensureSearch: async () => {
        await opts.ensureSearch?.();
        return { ok: true, value: { engine: {} } as never };
      },
      ...(opts.ensureEngine ? { ensureEngine: opts.ensureEngine as never } : {}),
      ...(opts.readyEngine ? { readyEngine: opts.readyEngine as never } : {}),
      routing: opts.routing ?? (async () => undefined),
      openProjects: () => [...(open.project ? [open.project.sourcePath] : []), ...extras.now],
      label: (p: string) =>
        p === tam.sourcePath && extras.now.includes("/fw/tam-old/tam.fwdata")
          ? "tam (tam)"
          : basename(p, ".fwdata"),
      restored: opts.restored ?? Promise.resolve(),
      onProjectEvent: (l) => {
        projectEvent = l;
        return { dispose() {} };
      },
      session: {
        get project() {
          return open.project;
        },
        index: opts.index as never,
      } as never,
      languages: { sourcesResolver: async () => undefined } as never,
      rpcCalls: [],
    },
  );
  h.provider?.resolveWebviewView({
    webview: { options: {}, postMessage: (m: unknown) => posted.push(m) },
    onDidDispose: () => {},
  });
  const current = () => h.handlers?.["search.current"]?.() as SearchState;
  /** Starts a search and returns what ends it. */
  const search = async (query: string) => {
    const before = h.runs.length;
    h.handlers?.["search.run"]?.({ query });
    await vi.waitFor(() => expect(h.runs).toHaveLength(before + 1));
    const settle = h.runs[before] as (r: Result<unknown>) => void;
    return async (r: Result<unknown> = found) => {
      settle(r);
      await new Promise((done) => setTimeout(done, 0));
    };
  };
  const pick = (project: typeof tam | undefined) => {
    const prev = open.project;
    open.project = project;
    const set = setOf();
    if (!project) {
      projectEvent({
        kind: "closed",
        ...(prev ? { oldCopy: prev.cachedPath, oldSource: prev.sourcePath } : {}),
        set,
      });
    } else if (
      prev &&
      prev.sourcePath === project.sourcePath &&
      prev.cachedPath !== project.cachedPath
    ) {
      projectEvent({
        kind: "reloaded",
        oldCopy: prev.cachedPath,
        newCopy: project.cachedPath,
        source: project.sourcePath,
        set,
      });
    } else {
      projectEvent({
        kind: "opened",
        ...(prev ? { oldCopy: prev.cachedPath, oldSource: prev.sourcePath } : {}),
        newCopy: project.cachedPath,
        source: project.sourcePath,
        set,
      });
    }
  };
  const added = (...sources: string[]) => {
    const before = extras.now;
    extras.now = sources;
    const dropped = before.filter((s) => !sources.includes(s));
    const set = setOf();
    if (dropped.length > 0 && sources.every((s) => before.includes(s))) {
      for (const s of dropped) projectEvent({ kind: "removed", oldCopy: s, source: s, set });
    } else {
      projectEvent({ kind: "set-changed", set });
    }
  };
  /** Starts a search without waiting for it to reach the files. */
  const run = (query: string) => h.handlers?.["search.run"]?.({ query });
  return { feature, posted, current, search, pick, open, extras, added, run };
}

describe("Search follows the open project (#644)", () => {
  it("drops the results and chosen morphemes and names the new project at once, keeping the typed text", async () => {
    const w = setup();
    w.current();
    const end = await w.search("AV | entry:e1 | msa:m1");
    await end();
    const before = w.current();
    expect(before).toMatchObject({ status: "done", project: "tam" });
    w.posted.length = 0;

    w.pick(swh);

    expect(w.posted).toContainEqual({ type: "vern.changed" });
    const after = w.feature.state();
    expect(after).toMatchObject({ status: "idle", project: "swh", query: "AV" });
    expect(after.outcome).toBeUndefined();
    expect(after.projectEpoch).not.toBe(before.projectEpoch);
    expect(after.resetKey).not.toBe(before.resetKey);
  });

  it("drops a failed search's error, and the project's name, when the project is closed", async () => {
    const w = setup();
    w.current();
    const end = await w.search("zz");
    await end({ ok: false, error: { code: "no_match", message: "nothing" } });

    w.pick(undefined);

    const after = w.feature.state();
    expect(after.status).toBe("idle");
    expect(after.error).toBeUndefined();
    expect(after.project).toBeUndefined();
  });

  it("changes nothing when the project already open is picked", async () => {
    const w = setup();
    w.current();
    const end = await w.search("AV | entry:e1");
    await end();
    const before = w.current();
    w.posted.length = 0;

    w.pick({ ...tam });

    expect(w.posted).toEqual([]);
    expect(w.feature.state()).toEqual(before);
  });

  it("drops the results but keeps the chosen morphemes when the same project's grammar was read again", async () => {
    const w = setup();
    w.current();
    const end = await w.search("entry:e1");
    await end();
    const before = w.current();

    w.pick({ ...tam, cachedPath: "/cache/tam-2/tam.fwdata" });

    const after = w.feature.state();
    expect(after).toMatchObject({ status: "idle", query: "entry:e1" });
    expect(after.projectEpoch).toBe(before.projectEpoch);
  });

  it("does not show the old results under the new name when the page asks before the change is announced", async () => {
    const w = setup();
    w.current();
    const end = await w.search("AV");
    await end();

    w.open.project = swh;

    expect(w.current()).toMatchObject({ status: "idle", project: "swh" });
    expect(w.current().outcome).toBeUndefined();
  });

  it("refreshes the project label on set-changed and removed when a same-name extra comes or goes (#677)", async () => {
    const w = setup();
    expect(w.current().project).toBe("tam");
    const tamOld = "/fw/tam-old/tam.fwdata";
    w.added(tamOld);
    expect(w.current().project).toBe("tam (tam)");
    w.added();
    expect(w.current().project).toBe("tam");
  });

  it("offers Search Morphemes the last query without the old project's entries", async () => {
    const w = setup();
    const end = await w.search("AV | entry:e1 | msa:m1");
    await end();
    const prefill = async () => {
      await h.commands["vern.searchMorphemes"]?.();
      return h.prefill;
    };
    expect(await prefill()).toBe("AV | entry:e1 | msa:m1");

    w.pick(swh);

    expect(await prefill()).toBe("AV");
  });

  it("drops the old project's late answer after a switch there and back with a new search", async () => {
    const w = setup();
    w.current();
    const oldEnd = await w.search("AV");
    w.pick(swh);
    await oldEnd();
    expect(w.feature.state()).toMatchObject({ status: "idle", project: "swh" });
    expect(w.feature.state().outcome).toBeUndefined();

    const second = await w.search("BV");
    w.pick(tam);
    const third = await w.search("CV");
    await second();
    expect(w.feature.state()).toMatchObject({ status: "running", query: "CV", project: "tam" });
    await third();
    expect(w.feature.state()).toMatchObject({ status: "done", query: "CV" });
  });
});

describe("Search when a project is added or removed (#650)", () => {
  const second = "/fw/second/second.fwdata";

  it("keeps the results and says they do not include an added project, without searching", async () => {
    const w = setup();
    await (await w.search("AV"))();
    const before = w.posted.length;
    w.added(second);
    expect(w.posted.length).toBeGreaterThan(before);
    expect(w.current()).toMatchObject({ status: "done", outcome, notSearched: ["second"] });
    expect(h.runs).toHaveLength(1);
    await (await w.search("AV"))();
    expect(w.current().notSearched).toBeUndefined();
  });

  it("drops the results when a project they counted is removed, and says which", async () => {
    const w = setup();
    w.extras.now = [second];
    await (await w.search("AV | entry:e1"))();
    w.added();
    const state = w.current();
    expect(state).toMatchObject({ status: "idle", removed: ["second"], query: "AV | entry:e1" });
    expect(state.outcome).toBeUndefined();
    expect(h.runs).toHaveLength(1);
    await (await w.search("AV"))();
    expect(w.current().removed).toBeUndefined();
  });

  it("removes only the gone project's hits and recomputes totals when the outcome carries byProject (#651)", async () => {
    const w = setup();
    w.extras.now = [second];
    const routedOutcome: WorkspaceOutcome = {
      hits: [
        {
          wordform: "செல்",
          project: tam.sourcePath,
          answer: "confirmed",
          analyses: [],
          occurrences: [],
          occurrenceCount: 3,
          perFile: { "a.txt": 3 },
        },
        {
          wordform: "kitab",
          project: second,
          answer: "confirmed",
          analyses: [],
          occurrences: [],
          occurrenceCount: 2,
          perFile: { "b.fw.md": 2 },
        },
      ],
      counts: { confirmed: 2, maybe: 0, no: 1, undecided: 0 },
      tokens: { confirmed: 5, maybe: 0, no: 0, undecided: 0 },
      deadlineSettled: 0,
      files: 2,
      skipped: [],
      readErrors: [],
      problemFiles: [],
      wordforms: 3,
      truncated: 0,
      omitted: { files: 0, oversize: 0, overTotal: 0 },
      resolved: [],
      coverage: { words: { searched: 3, total: 3 }, files: { searched: 2, total: 2 } },
      confirm: { survivors: 2, parsed: 2, stopped: false },
      byProject: {
        [tam.sourcePath]: {
          counts: { confirmed: 1, maybe: 0, no: 1, undecided: 0 },
          tokens: { confirmed: 3, maybe: 0, no: 0, undecided: 0 },
          wordforms: 2,
          omittedWords: 0,
          truncated: 0,
          prescreened: 0,
          deadlineSettled: 0,
          confirm: { survivors: 1, parsed: 1 },
        },
        [second]: {
          counts: { confirmed: 1, maybe: 0, no: 0, undecided: 0 },
          tokens: { confirmed: 2, maybe: 0, no: 0, undecided: 0 },
          wordforms: 1,
          omittedWords: 0,
          truncated: 0,
          prescreened: 0,
          deadlineSettled: 0,
          confirm: { survivors: 1, parsed: 1 },
        },
      },
    };
    await (await w.search("AV"))({ ok: true, value: routedOutcome });
    w.added();
    const after = w.current();
    expect(after.status).toBe("done");
    expect(after.removed).toEqual(["second"]);
    expect(after.notSearched).toBeUndefined();
    expect(after.outcome?.hits.map((x) => x.wordform)).toEqual(["செல்"]);
    expect(after.outcome?.counts).toEqual({ confirmed: 1, maybe: 0, no: 1, undecided: 0 });
    expect(after.outcome?.tokens).toEqual({ confirmed: 3, maybe: 0, no: 0, undecided: 0 });
    expect(after.outcome?.wordforms).toBe(2);
    // Adding the removed project back clears `removed` and surfaces `notSearched`.
    w.added(second);
    const back = w.current();
    expect(back.removed).toBeUndefined();
    expect(back.notSearched).toEqual(["second"]);
  });

  it("keeps the results when a project added after the search is removed again", async () => {
    const w = setup();
    await (await w.search("AV"))();
    w.added(second);
    w.added();
    const state = w.current();
    expect(state).toMatchObject({ status: "done", outcome });
    expect(state.notSearched).toBeUndefined();
    expect(state.removed).toBeUndefined();
  });

  it("stops a running search when a project it is searching is removed", async () => {
    const w = setup();
    w.extras.now = [second];
    const end = await w.search("AV");
    w.added();
    await end();
    expect(w.current()).toMatchObject({ status: "idle", removed: ["second"] });
    expect(w.current().outcome).toBeUndefined();
  });

  it("lets a running search finish when a project is added, and says it is not included", async () => {
    const w = setup();
    const end = await w.search("AV");
    w.added(second);
    await end();
    expect(w.current()).toMatchObject({ status: "done", outcome, notSearched: ["second"] });
  });

  it("does not stop a new search for the projects it changes itself before reading", async () => {
    let change = async () => {};
    const w = setup({
      routing: async () => {
        await change();
        return undefined;
      },
    });
    w.extras.now = [second];
    await (await w.search("AV"))();
    change = async () => w.added();
    const end = await w.search("AV");
    await end();
    expect(w.current()).toMatchObject({ status: "done", outcome });
    expect(w.current().removed).toBeUndefined();
  });

  it("does not count a project added while the engine loads as searched", async () => {
    let loaded = () => {};
    const w = setup({ ensureSearch: () => new Promise<void>((r) => (loaded = r)) });
    w.run("AV");
    await new Promise((done) => setTimeout(done, 0));
    w.added(second);
    loaded();
    await vi.waitFor(() => expect(h.runs).toHaveLength(1));
    h.runs[0]?.(found);
    await vi.waitFor(() => expect(w.current().status).toBe("done"));
    expect(w.current().notSearched).toEqual(["second"]);
  });

  it("counts the restored project as searched by a search started during the restore", async () => {
    let done = () => {};
    const restored = new Promise<void>((r) => (done = r));
    // As the host's routing does, this one waits for the restore before the open set is read.
    const w = setup({
      before: true,
      restored,
      routing: async () => {
        await restored;
        return undefined;
      },
    });
    w.run("AV");
    await new Promise((r) => setTimeout(r, 0));
    w.open.project = tam;
    done();
    await vi.waitFor(() => expect(h.runs).toHaveLength(1));
    h.runs[0]?.(found);
    await vi.waitFor(() => expect(w.current().status).toBe("done"));
    expect(w.current().project).toBe("tam");
    expect(w.current().notSearched).toBeUndefined();
  });

  it("drops the removed line when the same project is added back", async () => {
    const w = setup();
    w.extras.now = [second];
    await (await w.search("AV"))();
    w.added();
    expect(w.current().removed).toEqual(["second"]);
    w.added(second);
    expect(w.current().removed).toBeUndefined();
  });

  it("says the first project picked is not in a search over only the added ones", async () => {
    const w = setup({ before: true });
    w.extras.now = [second];
    await (await w.search("AV"))();
    w.pick(tam);
    expect(w.current()).toMatchObject({ project: "tam", notSearched: ["tam"] });
  });
});

describe("Search opened during start-up (#647)", () => {
  it("is told the project's name when the restore ends, with no project event", async () => {
    let done = () => {};
    const w = setup({ before: true, restored: new Promise<void>((r) => (done = r)) });
    expect(w.current().project).toBeUndefined();
    const before = w.posted.length;
    w.open.project = tam;
    done();
    await vi.waitFor(() => expect(w.posted.length).toBeGreaterThan(before));
    expect(w.current().project).toBe("tam");
  });
});

describe("search.entries host guards", () => {
  it("does not cold-start serve for { sample: true }, using readyEngine only", async () => {
    const ensureSearch = vi.fn(async () => {});
    const ensureEngine = vi.fn(async () => ({ ok: true as const, value: {} }));
    const readyEngine = vi.fn(() => undefined);
    setup({ ensureSearch, ensureEngine, readyEngine });
    const res = await h.handlers?.["search.entries"]?.({ sample: true });
    expect(res).toBeNull();
    expect(readyEngine).toHaveBeenCalledTimes(1);
    expect(ensureSearch).not.toHaveBeenCalled();
    expect(ensureEngine).not.toHaveBeenCalled();
  });

  it("drops stale search.entries text results if the project changes mid-request", async () => {
    let releaseEngine!: (r: Result<unknown>) => void;
    const lexiconSearch = vi.fn(async () => ({
      ok: true as const,
      value: {
        rows: [
          {
            entryGuid: "g1",
            kind: "root" as const,
            form: "ga",
            gloss: "go",
            category: "v",
            matchedField: "form" as const,
            matchedSpans: [],
            score: 0,
          },
        ],
        totalMatched: 1,
        didYouMean: null,
        counts: { kind: {}, category: {}, slot: {} },
      },
    }));
    const w = setup({
      ensureEngine: () =>
        new Promise<Result<unknown>>((resolve) => {
          releaseEngine = resolve;
        }),
    });
    const pending = h.handlers?.["search.entries"]?.({ text: "ga" }) as Promise<unknown>;
    w.pick(swh);
    releaseEngine({ ok: true, value: { lexiconSearch } });
    expect(await pending).toBeNull();
    expect(lexiconSearch).not.toHaveBeenCalled();
  });
});
