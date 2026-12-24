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
  const read: string[] = [];
  /** The unknown words each reading finds. */
  const words = { now: ["kitabu", "kiti"] };
  const log: string[] = [];
  let posted = 0;
  let grammars = () => {};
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
      defaultProject: () => "p",
      engineFor: async () => ({ ok: true, value: engine }),
      nameOf: (p: string) => p,
      // As `ProjectNames` does: a project is told apart once another is open.
      label: (p: string) => (catalog.now.some((c) => c.project === "r") ? `${p} (folder)` : p),
      sharedLabel: (p: string) => p,
      lexiconNotices: { get: () => undefined, onChange: () => () => {} },
      onProjectChanged: () => ({ dispose() {} }),
      onGrammarsChanged: (l: () => void) => {
        grammars = l;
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
    onDidDispose: () => {},
    webview: {
      options: {},
      postMessage: async () => {
        posted++;
        return true;
      },
    },
  };
  let shown = () => {};
  const c = feature.controller;
  return {
    c,
    engine,
    read,
    log,
    words,
    posted: () => posted,
    labels: () => c.state().projects.map((p) => p.label),
    notes: () => c.state().notes,
    open: async () => {
      h.provider?.resolveWebviewView(view);
      await settle();
    },
    openGrammars: async (...open: Open[]) => {
      catalog.now = catalogOf(open);
      grammars();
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
