import { FakeEngine, type GenerateOutcome, type PanGlossEngine, type Result } from "@vern/engine";
import type { BuildWordMorpheme, BuildWordState } from "@vern/ui/host";
import { describe, expect, it, vi } from "vitest";

// Build a Word follows the open project (#639). The vscode module is a small fake and the page is not loaded:
// what is under test is what the view is told and answered when the project is picked, switched or closed.
const h = vi.hoisted(() => ({
  provider: undefined as undefined | { resolveWebviewView(v: unknown): void },
  handlers: undefined as undefined | Record<string, (p?: unknown) => unknown>,
}));

vi.mock("vscode", () => ({
  window: {
    registerWebviewViewProvider: (_id: string, p: typeof h.provider) => {
      h.provider = p;
      return { dispose() {} };
    },
  },
  commands: { registerCommand: () => ({ dispose() {} }) },
  workspace: {
    onDidChangeConfiguration: () => ({ dispose() {} }),
    getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
  },
}));
vi.mock("../webview-panel.ts", () => ({
  pageRoot: () => "",
  wirePage: (_c: unknown, _w: unknown, page: { handlers: typeof h.handlers }) => {
    h.handlers = page.handlers;
  },
}));

import { register } from "./build-word.ts";

const root: BuildWordMorpheme = {
  key: "r1",
  entryGuid: "e",
  msaGuid: "m",
  msaClass: "MoStemMsa",
  form: "go",
  category: "v",
};
const affix: BuildWordMorpheme = { ...root, key: "a1", form: "-ed" };
const outcome = {
  complete: true,
  stopReason: null,
  workUnits: 1,
  seedChoices: 1,
  traceSteps: 1,
  limits: { generationCap: 1, maxSeeds: 1, maxTraceSteps: 1 },
  seeds: [],
} satisfies GenerateOutcome;

async function setup(
  restored: Promise<unknown> = Promise.resolve(),
  readyEngine?: () => PanGlossEngine | undefined,
) {
  const engine = new FakeEngine({ analyses: {}, known: [], generate: () => outcome });
  await engine.loadProject("/p");
  const open: { cachedPath: string | undefined } = { cachedPath: "/cache/one" };
  /** Set to hold the engine back, as a slow PanGloss would. */
  const slow: { engine?: Promise<Result<PanGlossEngine>> } = {};
  let projectChanged = () => {};
  const posted: unknown[] = [];
  const feature = register({ subscriptions: [] } as never, {
    session: {
      get project() {
        return open.cachedPath ? { cachedPath: open.cachedPath } : undefined;
      },
      get index() {
        return undefined;
      },
    } as never,
    ensureEngine: async () => slow.engine ?? { ok: true, value: engine },
    ...(readyEngine ? { readyEngine } : {}),
    search: { searchMorphemes: async () => ({ kind: "no-project" }) },
    words: { controller: { scanned: undefined } as never },
    onProjectChanged: ((l: () => void) => {
      projectChanged = l;
      return { dispose() {} };
    }) as never,
    restored,
    rpcCalls: [],
  });
  h.provider?.resolveWebviewView({
    webview: { options: {}, postMessage: (m: unknown) => posted.push(m) },
    onDidDispose: () => {},
  });
  const current = () => h.handlers?.["buildWord.current"]?.() as Promise<BuildWordState>;
  const switchTo = (cachedPath: string | undefined) => {
    open.cachedPath = cachedPath;
    projectChanged();
  };
  return { feature, engine, slow, posted, current, switchTo };
}

describe("Build a Word follows the open project (#639)", () => {
  it.each([
    ["another project", "/cache/two", "ready"],
    ["no project", undefined, "no-project"],
  ])("keeps nothing of the old project after a switch to %s", async (_name, next, availability) => {
    const w = await setup();
    await w.feature.setRoot(root);
    await w.feature.setAffixes([affix]);
    const before = await w.current();
    expect(before.affixes).toHaveLength(1);
    expect(before.outcome).toBeDefined();
    w.posted.length = 0;

    w.switchTo(next);

    expect(w.posted).toContainEqual({ type: "vern.changed" });
    const after = await w.current();
    expect(after.availability).toBe(availability);
    expect(after.root).toBeUndefined();
    expect(after.affixes).toEqual([]);
    expect(after.outcome).toBeUndefined();
    expect(after.resetKey).not.toBe(before.resetKey);
  });

  it("keeps the half-built word when the project did not change: the same one picked, or an added one reloaded (#644)", async () => {
    const w = await setup();
    await w.feature.setRoot(root);
    await w.feature.setAffixes([affix]);
    const before = await w.current();
    w.posted.length = 0;

    w.switchTo("/cache/one");

    expect(w.posted).toEqual([]);
    expect(await w.current()).toEqual(before);
  });

  it("drops an answer that arrives after the switch", async () => {
    const w = await setup();
    let answer: (r: Result<PanGlossEngine>) => void = () => {};
    w.slow.engine = new Promise((r) => {
      answer = r;
    });
    const running = w.feature.setRoot(root);
    w.switchTo("/cache/two");
    answer({ ok: true, value: w.engine });
    await running;

    const after = await w.current();
    expect(after.root).toBeUndefined();
    expect(after.outcome).toBeUndefined();
    expect(after.generating).toBe(false);
  });

  it("answers the page only after the last project is restored, so it never says none is open", async () => {
    let restore: () => void = () => {};
    const w = await setup(
      new Promise<void>((r) => {
        restore = r;
      }),
    );
    const answered = vi.fn();
    const first = w.current().then(answered);
    await new Promise((r) => setTimeout(r, 0));
    expect(answered).not.toHaveBeenCalled();
    restore();
    await first;
    expect(answered).toHaveBeenCalledWith(expect.objectContaining({ project: "/cache/one" }));
  });

  it("uses entryFromEngine for entry.get when a ready engine supports lexiconEntry", async () => {
    const item = {
      id: "E1",
      headword: { ta: "செல்" },
      lexemeForm: { ta: "செல்" },
      morphType: {},
      allomorphs: [],
      msas: [],
      senses: [],
    };
    const eng = new FakeEngine({ analyses: {}, known: [], lexiconEntries: [item] });
    await eng.loadProject("/cache/one");
    await setup(Promise.resolve(), () => eng);
    const entry = await (h.handlers?.["entry.get"]?.({ id: "e1" }) as Promise<unknown>);
    expect(entry).toMatchObject({ id: "E1", headword: { ta: "செல்" }, entryRefs: [] });
    expect(eng.lexiconEntryCalls).toEqual([{ entryIds: ["e1"] }]);
  });
});
