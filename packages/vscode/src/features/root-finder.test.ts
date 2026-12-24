import { FakeEngine, posSignature } from "@vern/engine";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The Root finder follows the open grammars as the Words view does (#614). The vscode module is a small fake, and
// the words reading is a stub: what is under test is which projects the view offers and reads.
const h = vi.hoisted(() => ({
  provider: undefined as undefined | { resolveWebviewView(v: unknown): void },
}));

vi.mock("vscode", () => ({
  window: {
    registerWebviewViewProvider: (_id: string, p: typeof h.provider) => {
      h.provider = p;
      return { dispose() {} };
    },
  },
  workspace: { workspaceFolders: [] },
}));
vi.mock("../webview-panel.ts", () => ({ pageRoot: () => "", wirePage: () => {} }));

import type { ProjectEvent } from "../project-registry.ts";
import { register } from "./root-finder.ts";

const settle = () => new Promise((r) => setTimeout(r, 0));

const NOUN = posSignature({ id: "n", label: "noun" }, 3);
const choice = (stem: string) => ({
  stem,
  classes: [NOUN],
  info: { [NOUN.id]: { name: "noun", parts: [], sampleRoots: [] } },
  parse: { morphemes: [stem], rootIndex: 0 },
});

/** A project by name, with its writing systems; a bare name has a language of its own. */
type Open = string | [string, ...string[]];
const catalogOf = (open: Open[]) =>
  open.map((o) => {
    const [project, ...vernacular] = typeof o === "string" ? [o, o] : o;
    return { project, vernacular };
  });

async function setup() {
  const engine = new FakeEngine({
    analyses: {},
    known: [],
    stems: { kitabu: [choice("kitab")], kiti: [choice("kit")] },
  });
  await engine.loadProject("p");
  const catalog = { now: catalogOf([["p", "sw"]]) };
  const defaultProj = { now: "p" as string | undefined };
  const sources = new Map<string, string>();
  const read: string[] = [];
  /** The unknown words each reading finds. */
  const words = { now: ["kitabu", "kiti"] };
  const log: string[] = [];
  let posted = 0;
  let onEvent = (_e: ProjectEvent) => {};
  const snapshotOf = () => ({
    entries: [],
    defaultCopy: defaultProj.now,
    defaultSource: defaultProj.now ? (sources.get(defaultProj.now) ?? defaultProj.now) : undefined,
    catalog: catalog.now,
    sources: catalog.now.map((c) => sources.get(c.project) ?? c.project),
  });
  const feature = register(
    { subscriptions: [] } as never,
    {
      words: {
        createController: () => ({
          setFilter: async () => {},
          view: () => ({ status: "done" }),
          classified: (project: string) => {
            read.push(project);
            log.push("read");
            return words.now.map((word, i) => ({ word, count: 2 - i, class: "unknown" }));
          },
          invalidate: () => {},
          dispose: () => {},
        }),
        onScanInvalidated: () => ({ dispose() {} }),
        follow: () => void log.push("follow"),
      },
      catalog: async () => catalog.now,
      defaultProject: () => defaultProj.now,
      engineFor: async () => ({ ok: true, value: engine }),
      nameOf: (p: string) => p,
      sourceOf: (p: string) => sources.get(p) ?? p,
      // As `ProjectNames` does: a project is told apart once another is open.
      label: (p: string) =>
        catalog.now.some((c) => c.project === "r")
          ? `${sources.get(p) ?? p} (folder)`
          : (sources.get(p) ?? p),
      sharedLabel: (p: string) => p,
      lexiconNotices: { get: () => undefined, onChange: () => () => {} },
      onProjectEvent: (l: (e: ProjectEvent) => void) => {
        onEvent = l;
        return { dispose() {} };
      },
      rpcCalls: [],
      log: () => {},
    } as never,
  );
  const view = {
    visible: true,
    onDidChangeVisibility: (f: () => void) => {
      shown = f;
    },
    onDidDispose: (f: () => void) => {
      disposed = f;
    },
    webview: {
      options: {},
      postMessage: async () => {
        posted++;
        return true;
      },
    },
  };
  let shown = () => {};
  let disposed = () => {};
  const c = feature.controller;
  return {
    c,
    engine,
    read,
    log,
    words,
    sources,
    posted: () => posted,
    labels: () => c.state().projects.map((p) => p.label),
    notes: () => c.state().notes,
    open: async () => {
      h.provider?.resolveWebviewView(view);
      await settle();
    },
    disposeView: () => {
      disposed();
    },
    emitOpenedSameSource: (oldCopy: string, newCopy: string, source: string) => {
      defaultProj.now = newCopy;
      catalog.now = catalogOf([[newCopy, "sw"]]);
      onEvent({
        kind: "opened",
        oldCopy,
        oldSource: source,
        newCopy,
        source,
        set: snapshotOf(),
      });
    },
    openGrammars: async (...open: Open[]) => {
      const before = catalog.now;
      catalog.now = catalogOf(open);
      const removed = before.filter((b) => !catalog.now.some((c) => c.project === b.project));
      const set = snapshotOf();
      if (
        removed.length > 0 &&
        catalog.now.every((c) => before.some((b) => b.project === c.project))
      ) {
        for (const r of removed)
          onEvent({
            kind: "removed",
            oldCopy: r.project,
            source: sources.get(r.project) ?? r.project,
            set,
          });
      } else {
        onEvent({ kind: "set-changed", set });
      }
      await settle();
    },
    changeProject: async (nextDefault: string | undefined, ...open: Open[]) => {
      const prevCatalog = catalog.now;
      const prevDefault = defaultProj.now;
      defaultProj.now = nextDefault;
      catalog.now = catalogOf(open);
      const set = snapshotOf();
      if (nextDefault === undefined && catalog.now.length === 0) {
        onEvent({ kind: "closed", ...(prevDefault ? { oldCopy: prevDefault } : {}), set });
      } else {
        const reloadedPair = prevCatalog.find((b) => {
          const src = sources.get(b.project);
          return (
            src !== undefined &&
            !catalog.now.some((c) => c.project === b.project) &&
            catalog.now.some((c) => sources.get(c.project) === src)
          );
        });
        if (reloadedPair) {
          const src = sources.get(reloadedPair.project) as string;
          const next = catalog.now.find((c) => sources.get(c.project) === src) as {
            project: string;
          };
          onEvent({
            kind: "reloaded",
            oldCopy: reloadedPair.project,
            newCopy: next.project,
            source: src,
            set,
          });
        } else {
          onEvent({
            kind: "opened",
            ...(prevDefault
              ? { oldCopy: prevDefault, oldSource: sources.get(prevDefault) ?? prevDefault }
              : {}),
            ...(nextDefault
              ? { newCopy: nextDefault, source: sources.get(nextDefault) ?? nextDefault }
              : {}),
            set,
          });
        }
      }
      await settle();
    },
    setVisible: async (visible: boolean) => {
      view.visible = visible;
      shown();
      await settle();
    },
    offered: () => c.state().projects.map((p) => p.project),
    selected: () => c.state().project,
    stems: () => c.state().rows.map((r) => r.stem),
  };
}

const P: Open = ["p", "sw"];
/** A project that takes words from `p`: its own language `sw-TZ` was `p`'s by the router's same-language match. */
const TZ: Open = ["tz", "sw-TZ"];

describe("the Root finder follows the open grammars (#614)", () => {
  beforeEach(() => {
    h.provider = undefined;
  });

  it("offers a project of another language, keeping the run, its rows and the rejected ones", async () => {
    const t = await setup();
    await t.open();
    await t.c.run();
    t.c.reject("p", [t.c.state().rows.find((r) => r.stem === "kit")?.key as string]);
    const reads = t.read.length;
    await t.openGrammars(P, "q");
    expect(t.offered()).toEqual(["p", "q"]);
    expect(t.selected()).toBe("p");
    expect(t.c.state().status).toBe("done");
    expect(t.stems()).toEqual(["kitab"]);
    await t.openGrammars(P);
    expect(t.stems()).toEqual(["kitab"]);
    expect(t.read).toHaveLength(reads);
  });

  it("names the projects again, and tells the page, when one is added or removed (#677)", async () => {
    const t = await setup();
    await t.open();
    await t.c.run();
    expect(t.labels()).toEqual(["p"]);
    const before = t.posted();
    await t.openGrammars(P, "r");
    expect(t.labels()).toEqual(["p (folder)", "r (folder)"]);
    expect(t.posted()).toBeGreaterThan(before);
    await t.openGrammars(P);
    expect(t.labels()).toEqual(["p"]);
  });

  it("does not abort a run for a project of another language", async () => {
    const t = await setup();
    await t.open();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const stems = t.engine.stems.bind(t.engine);
    t.engine.stems = async (...args) => {
      await gate;
      return stems(...args);
    };
    const run = t.c.run();
    await settle();
    expect(t.c.state().status).toBe("running");
    await t.openGrammars(P, "q");
    expect(t.c.state().status).toBe("running");
    release();
    await run;
    expect(t.stems()).toEqual(["kitab", "kit"]);
  });

  it("keeps the rows and rejects when the words it uses change, following the Words view first", async () => {
    const t = await setup();
    await t.open();
    await t.c.run();
    t.c.reject("p", [t.c.state().rows.find((r) => r.stem === "kit")?.key as string]);
    t.log.length = 0;
    await t.openGrammars(P, TZ);
    expect(t.log).toEqual(["follow", "read"]);
    expect(t.c.state().status).toBe("done");
    expect(t.stems()).toEqual(["kitab"]);
    await t.openGrammars(P);
    expect(t.stems()).toEqual(["kitab"]);
    expect(t.notes()).toEqual([]);
  });

  it("says so when rows leave because their words are now another project's", async () => {
    const t = await setup();
    await t.open();
    await t.c.run();
    t.words.now = ["kitabu"];
    await t.openGrammars(P, TZ);
    expect(t.stems()).toEqual(["kitab"]);
    expect(t.c.state().matching).toBe(1);
    expect(t.notes()).toEqual([
      "1 candidate root left the list: its words are no longer among the unknown words for p (changed in the files, or now checked by another project).",
    ]);
  });

  it("does not abort a run when the words it uses change, and leaves out the words it lost", async () => {
    const t = await setup();
    await t.open();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const stems = t.engine.stems.bind(t.engine);
    t.engine.stems = async (...args) => {
      await gate;
      return stems(...args);
    };
    const run = t.c.run();
    await settle();
    t.words.now = ["kitabu"];
    await t.openGrammars(P, TZ);
    expect(t.c.state().status).toBe("running");
    release();
    await run;
    expect(t.stems()).toEqual(["kitab"]);
  });

  it("drops a removed project's rows and says so", async () => {
    const t = await setup();
    await t.open();
    await t.openGrammars(P, "q");
    await t.c.setFilter({ pattern: "" }, "q");
    await t.c.run();
    await t.openGrammars(P);
    expect(t.selected()).toBe("p");
    expect(t.stems()).toEqual([]);
    expect(t.notes()).toEqual(["q is no longer open, so its candidate roots were dropped."]);
  });

  it("drops the removed project it was showing", async () => {
    const t = await setup();
    await t.open();
    await t.openGrammars(P, "q");
    await t.c.setFilter({ pattern: "" }, "q");
    await t.openGrammars(P);
    expect(t.offered()).toEqual(["p"]);
    expect(t.selected()).toBe("p");
    expect(t.read.at(-1)).toBe("p");
  });

  it("reads nothing while hidden, and reads again when shown", async () => {
    const t = await setup();
    await t.open();
    await t.setVisible(false);
    await t.openGrammars(P, TZ);
    expect(t.offered()).toEqual(["p", "tz"]);
    expect(t.read).toEqual(["p"]);
    await t.setVisible(true);
    expect(t.read).toEqual(["p", "p"]);
  });

  it("does nothing before it was opened", async () => {
    const t = await setup();
    await t.openGrammars(P, "q");
    await t.open();
    expect(t.read).toEqual(["p"]);
    expect(t.log).toEqual(["read"]);
  });

  it("keeps the rows of a hidden view and re-reads their words when it is shown", async () => {
    const t = await setup();
    await t.open();
    await t.c.run();
    await t.setVisible(false);
    t.words.now = ["kitabu"];
    await t.openGrammars(P, TZ);
    expect(t.read).toHaveLength(2);
    expect(t.stems()).toEqual(["kitab", "kit"]);
    await t.setVisible(true);
    expect(t.stems()).toEqual(["kitab"]);
    expect(t.read).toHaveLength(3);
  });
});

describe("the Root finder across project switches and reloads (#652)", () => {
  beforeEach(() => {
    h.provider = undefined;
  });

  const A: Open = ["a", "sw"];
  const B: Open = ["b", "fr"];
  const C: Open = ["c", "de"];

  it("keeps an added project's rows when the main project switches A -> C and routed words are unchanged", async () => {
    const t = await setup();
    await t.open();
    await t.openGrammars(A, B);
    await t.c.setFilter({ pattern: "" }, "b");
    await t.c.run();
    const key = t.c.state().rows.find((r) => r.stem === "kit")?.key as string;
    t.c.reject("b", [key]);
    const reads = t.read.length;

    await t.changeProject("c", C, B);

    expect(t.selected()).toBe("b");
    expect(t.offered()).toEqual(["c", "b"]);
    expect(t.c.state().status).toBe("done");
    expect(t.stems()).toEqual(["kitab"]);
    expect(t.notes()).toEqual([]);
    expect(t.read).toHaveLength(reads);
  });

  it("keeps the shown project's rows when an unrelated open project is reloaded", async () => {
    const t = await setup();
    t.sources.set("a", "A");
    t.sources.set("b1", "B");
    t.sources.set("b2", "B");
    await t.open();
    await t.changeProject("a", A, ["b1", "fr"]);
    await t.c.setFilter({ pattern: "" }, "a");
    await t.c.run();
    const reads = t.read.length;

    await t.changeProject("a", A, ["b2", "fr"]);

    expect(t.selected()).toBe("a");
    expect(t.offered()).toEqual(["a", "b2"]);
    expect(t.c.state().status).toBe("done");
    expect(t.stems()).toEqual(["kitab", "kit"]);
    expect(t.notes()).toEqual([]);
    expect(t.read).toHaveLength(reads);
  });

  it("drops stale rows, moves to the new copy and explains when the shown main project is reloaded", async () => {
    const t = await setup();
    t.sources.set("p", "Swahili");
    t.sources.set("p2", "Swahili");
    await t.open();
    await t.c.run();
    expect(t.stems()).toEqual(["kitab", "kit"]);

    await t.changeProject("p2", ["p2", "sw"], B);

    expect(t.selected()).toBe("p2");
    expect(t.offered()).toEqual(["p2", "b"]);
    expect(t.stems()).toEqual([]);
    expect(t.notes()).toEqual(["Swahili was reloaded, so its candidate roots were dropped."]);
  });

  it("treats re-picking a stale primary project (opened with same oldSource and source) as a reload", async () => {
    const t = await setup();
    t.sources.set("p", "Swahili");
    t.sources.set("p2", "Swahili");
    await t.open();
    await t.c.run();
    expect(t.stems()).toEqual(["kitab", "kit"]);

    // Explicitly send kind: "opened" with oldSource === source === "Swahili".
    t.emitOpenedSameSource("p", "p2", "Swahili");
    await settle();

    expect(t.selected()).toBe("p2");
    expect(t.stems()).toEqual([]);
    expect(t.notes()).toEqual(["Swahili was reloaded, so its candidate roots were dropped."]);
  });

  it("drops stale rows and stays on the added project's new copy when the shown added project is reloaded", async () => {
    const t = await setup();
    t.sources.set("a", "A");
    t.sources.set("b1", "French");
    t.sources.set("b2", "French");
    await t.open();
    await t.changeProject("a", A, ["b1", "fr"]);
    await t.c.setFilter({ pattern: "" }, "b1");
    await t.c.run();
    expect(t.stems()).toEqual(["kitab", "kit"]);

    await t.changeProject("a", A, ["b2", "fr"]);

    expect(t.selected()).toBe("b2");
    expect(t.offered()).toEqual(["a", "b2"]);
    expect(t.stems()).toEqual([]);
    expect(t.notes()).toEqual(["French was reloaded, so its candidate roots were dropped."]);
  });

  it("drops rows and says so when the shown main project is switched A -> C", async () => {
    const t = await setup();
    t.sources.set("p", "A");
    t.sources.set("c", "C");
    await t.open();
    await t.c.run();
    expect(t.stems()).toEqual(["kitab", "kit"]);

    await t.changeProject("c", C);

    expect(t.selected()).toBe("c");
    expect(t.offered()).toEqual(["c"]);
    expect(t.stems()).toEqual([]);
    expect(t.notes()).toEqual(["A is no longer open, so its candidate roots were dropped."]);
  });

  it("reroutes an added project's rows when switching main project A -> C changes its routed words", async () => {
    const t = await setup();
    await t.open();
    await t.changeProject("a", ["a", "sw"], ["b", "sw-TZ"]);
    await t.c.setFilter({ pattern: "" }, "b");
    await t.c.run();
    expect(t.stems()).toEqual(["kitab", "kit"]);

    // Switching main from sw (A) to fr (C) means sw words now fall back to b (sw-TZ).
    t.words.now = ["kitabu"];
    await t.changeProject("c", C, ["b", "sw-TZ"]);

    expect(t.selected()).toBe("b");
    expect(t.offered()).toEqual(["c", "b"]);
    expect(t.stems()).toEqual(["kitab"]);
    expect(t.notes()).toEqual([
      "1 candidate root left the list: its words are no longer among the unknown words for b (changed in the files, or now checked by another project).",
    ]);
  });

  it("clears cleanly when the last open project is closed", async () => {
    const t = await setup();
    await t.open();
    await t.c.run();
    expect(t.stems()).toEqual(["kitab", "kit"]);

    await t.changeProject(undefined);

    expect(t.selected()).toBeUndefined();
    expect(t.offered()).toEqual([]);
    expect(t.stems()).toEqual([]);
    expect(t.notes()).toEqual([]);
    expect(t.c.state().availability).toBe("no-project");
  });

  it("clears cleanly when the last open project is closed while the view is hidden", async () => {
    const t = await setup();
    await t.open();
    await t.c.run();
    await t.setVisible(false);

    await t.changeProject(undefined);

    expect(t.selected()).toBeUndefined();
    expect(t.offered()).toEqual([]);
    expect(t.stems()).toEqual([]);
    expect(t.notes()).toEqual([]);
    expect(t.c.state().availability).toBe("no-project");
  });

  it("serializes back-to-back projectChanged and grammarsChanged without dropping an added project's rows", async () => {
    const t = await setup();
    await t.open();
    await t.openGrammars(A, B);
    await t.c.setFilter({ pattern: "" }, "b");
    await t.c.run();
    const reads = t.read.length;

    // Fire projectChanged (A -> C) and grammarsChanged (adds D) without waiting between them.
    const first = t.changeProject("c", C, B);
    const second = t.openGrammars(C, B, ["d", "ja"]);
    await Promise.all([first, second]);

    expect(t.selected()).toBe("b");
    expect(t.offered()).toEqual(["c", "b", "d"]);
    expect(t.stems()).toEqual(["kitab", "kit"]);
    expect(t.notes()).toEqual([]);
    expect(t.read).toHaveLength(reads);
  });

  it("handles a project change while the view is disposed so re-resolving does not keep a stale project", async () => {
    const t = await setup();
    t.sources.set("p", "A");
    t.sources.set("c", "C");
    await t.open();
    await t.c.run();
    expect(t.stems()).toEqual(["kitab", "kit"]);

    t.disposeView();
    const readsBefore = t.read.length;
    await t.changeProject("c", C);
    expect(t.read).toHaveLength(readsBefore);
    expect(t.selected()).toBe("c");
    expect(t.offered()).toEqual(["c"]);
    expect(t.stems()).toEqual([]);
    expect(t.notes()).toEqual(["A is no longer open, so its candidate roots were dropped."]);

    await t.open();
    expect(t.selected()).toBe("c");
    expect(t.offered()).toEqual(["c"]);
    expect(t.read.at(-1)).toBe("c");
  });

  it("drops stale rows without reading while hidden when the shown project reloads, then reads on show", async () => {
    const t = await setup();
    t.sources.set("p", "Swahili");
    t.sources.set("p2", "Swahili");
    await t.open();
    await t.c.run();
    expect(t.stems()).toEqual(["kitab", "kit"]);

    await t.setVisible(false);
    const readsBefore = t.read.length;
    await t.changeProject("p2", ["p2", "sw"]);
    expect(t.read).toHaveLength(readsBefore);
    expect(t.selected()).toBe("p2");
    expect(t.stems()).toEqual([]);
    expect(t.notes()).toEqual(["Swahili was reloaded, so its candidate roots were dropped."]);

    await t.setVisible(true);
    expect(t.read).toHaveLength(readsBefore + 1);
    expect(t.read.at(-1)).toBe("p2");
    expect(t.notes()).toEqual(["Swahili was reloaded, so its candidate roots were dropped."]);
  });
});
