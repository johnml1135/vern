import { beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in for the vscode module: tabs, visible editors and the three events ShownDocuments listens to.
const h = vi.hoisted(() => {
  const handlers: Record<string, ((e?: unknown) => void)[]> = {};
  const on = (name: string) => (fn: (e?: unknown) => void) => {
    handlers[name] = [...(handlers[name] ?? []), fn];
    return { dispose: () => {} };
  };
  return {
    handlers,
    on,
    fire: (name: string) => {
      for (const fn of handlers[name] ?? []) fn();
    },
    state: {
      groups: [] as { tabs: { input: unknown; isActive: boolean }[] }[],
      editors: [] as { document: { uri: { toString(): string } } }[],
      docs: [] as { isClosed: boolean; uri: { toString(): string } }[],
    },
  };
});

vi.mock("vscode", () => {
  type Uri = { toString(): string };
  class TabInputText {
    uri: Uri;
    constructor(uri: Uri) {
      this.uri = uri;
    }
  }
  class TabInputTextDiff {
    original: Uri;
    modified: Uri;
    constructor(original: Uri, modified: Uri) {
      this.original = original;
      this.modified = modified;
    }
  }
  return {
    TabInputText,
    TabInputTextDiff,
    EventEmitter: class {
      #l: (() => void)[] = [];
      event = (l: () => void) => {
        this.#l.push(l);
        return { dispose: () => {} };
      };
      fire() {
        for (const l of this.#l) l();
      }
      dispose() {}
    },
    window: {
      tabGroups: {
        get all() {
          return h.state.groups;
        },
        onDidChangeTabs: h.on("tabs"),
        onDidChangeTabGroups: h.on("groups"),
      },
      get visibleTextEditors() {
        return h.state.editors;
      },
      onDidChangeVisibleTextEditors: h.on("editors"),
    },
    workspace: {
      get textDocuments() {
        return h.state.docs;
      },
    },
  };
});

const { TabInputText } = await import("vscode");
const { ShownDocuments } = await import("./shown-documents.ts");

const uri = (s: string) => ({ toString: () => s });
const doc = (s: string) => ({ isClosed: false, uri: uri(s) });
const textTab = (s: string, isActive = true) => ({
  input: new TabInputText(uri(s) as never),
  isActive,
});
beforeEach(() => {
  for (const k of Object.keys(h.handlers)) delete h.handlers[k];
  h.state.groups = [];
  h.state.editors = [];
  h.state.docs = [];
});

describe("ShownDocuments", () => {
  it("does not show a document whose tab is behind another tab, and shows it again when it comes forward", () => {
    const first = doc("file:///g.md");
    const other = doc("file:///o.txt");
    h.state.docs = [first, other];
    h.state.groups = [{ tabs: [textTab("file:///g.md"), textTab("file:///o.txt", false)] }];
    const shown = new ShownDocuments();
    const changes = vi.fn();
    shown.onDidChangeShown(changes);
    h.state.groups = [{ tabs: [textTab("file:///g.md", false), textTab("file:///o.txt")] }];
    h.fire("tabs");
    expect(shown.isShown(first as never)).toBe(false);
    expect(shown.documents()).toEqual([other]);
    h.state.groups = [{ tabs: [textTab("file:///g.md"), textTab("file:///o.txt", false)] }];
    h.fire("tabs");
    expect(shown.isShown(first as never)).toBe(true);
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it("reports one change for a tab switch, though the tab event and the visible-editors event both arrive", () => {
    h.state.groups = [{ tabs: [textTab("file:///a.txt"), textTab("file:///b.txt", false)] }];
    const shown = new ShownDocuments();
    const changes = vi.fn();
    const editors = vi.fn();
    shown.onDidChangeShown(changes);
    shown.onDidChangeEditors(editors);
    h.state.groups = [{ tabs: [textTab("file:///a.txt", false), textTab("file:///b.txt")] }];
    h.fire("tabs");
    h.state.editors = [{ document: { uri: uri("file:///b.txt") } }];
    h.fire("editors");
    expect(changes).toHaveBeenCalledTimes(1);
    // The lens still hears that a text editor appeared, to paint on it.
    expect(editors).toHaveBeenCalledTimes(1);
  });

  it("does not report a change when an event leaves the shown set as it was", () => {
    h.state.groups = [{ tabs: [textTab("file:///a.txt")] }];
    const shown = new ShownDocuments();
    const changes = vi.fn();
    shown.onDidChangeShown(changes);
    h.fire("tabs");
    h.fire("groups");
    expect(changes).not.toHaveBeenCalled();
  });
});
