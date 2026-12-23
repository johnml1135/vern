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

function setup() {
  const catalog = { now: [{ project: "p", vernacular: ["x"] }] };
  const read: string[] = [];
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
            return [];
          },
          invalidate: () => {},
          dispose: () => {},
        }),
        onScanInvalidated: () => ({ dispose() {} }),
      },
      catalog: async () => catalog.now,
      defaultProject: () => "p",
      engineFor: async () => ({ ok: false, error: { code: "x", message: "x" } }),
      nameOf: (p: string) => p,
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
    webview: { options: {}, postMessage: async () => true },
  };
  let shown = () => {};
  return {
    read,
    view,
    open: async () => {
      h.provider?.resolveWebviewView(view);
      await settle();
    },
    openGrammars: async (...projects: string[]) => {
      catalog.now = projects.map((project) => ({ project, vernacular: [project] }));
      grammars();
      await settle();
    },
    setVisible: async (visible: boolean) => {
      view.visible = visible;
      shown();
      await settle();
    },
    offered: () => feature.controller.state().projects.map((p) => p.project),
    selected: () => feature.controller.state().project,
    select: async (project: string) => {
      await feature.controller.setFilter({ pattern: "" }, project);
    },
  };
}

describe("the Root finder follows the open grammars (#614)", () => {
  beforeEach(() => {
    h.provider = undefined;
  });

  it("offers a project added while it is open, keeping the language chosen", async () => {
    const t = setup();
    await t.open();
    expect(t.offered()).toEqual(["p"]);
    await t.openGrammars("p", "q");
    expect(t.offered()).toEqual(["p", "q"]);
    expect(t.selected()).toBe("p");
    expect(t.read).toEqual(["p", "p"]);
  });

  it("drops a removed project, also the one it was showing", async () => {
    const t = setup();
    await t.open();
    await t.openGrammars("p", "q");
    await t.select("q");
    await t.openGrammars("p");
    expect(t.offered()).toEqual(["p"]);
    expect(t.selected()).toBe("p");
    expect(t.read.at(-1)).toBe("p");
  });

  it("reads nothing while hidden, and reads again when shown", async () => {
    const t = setup();
    await t.open();
    await t.setVisible(false);
    await t.openGrammars("p", "q");
    expect(t.offered()).toEqual(["p", "q"]);
    expect(t.read).toEqual(["p"]);
    await t.setVisible(true);
    expect(t.read).toEqual(["p", "p"]);
  });

  it("does nothing before it was opened, or when the routing is unchanged", async () => {
    const t = setup();
    await t.openGrammars("p", "q");
    await t.open();
    expect(t.read).toEqual(["p"]);
    await t.openGrammars("p", "q");
    expect(t.read).toEqual(["p"]);
  });
});
