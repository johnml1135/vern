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

import { register } from "./search.ts";

const outcome = {
  hits: [],
  counts: { confirmed: 1 },
  problemFiles: [],
} as unknown as WorkspaceOutcome;
const found: Result<WorkspaceOutcome> = { ok: true, value: outcome };
const tam = { sourcePath: "/fw/tam/tam.fwdata", cachedPath: "/cache/tam-1/tam.fwdata" };
const swh = { sourcePath: "/fw/swh/swh.fwdata", cachedPath: "/cache/swh-1/swh.fwdata" };

function setup() {
  h.runs.length = 0;
  const open: { project: typeof tam | undefined } = { project: tam };
  let projectChanged = () => {};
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
      ensureSearch: async () => ({ ok: true, value: { engine: {} } as never }),
      routing: async () => undefined,
      session: {
        get project() {
          return open.project;
        },
        index: undefined,
      } as never,
      languages: { sourcesResolver: async () => undefined } as never,
      onProjectChanged: ((l: () => void) => {
        projectChanged = l;
        return { dispose() {} };
      }) as never,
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
    open.project = project;
    projectChanged();
  };
  return { feature, posted, current, search, pick, open };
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
