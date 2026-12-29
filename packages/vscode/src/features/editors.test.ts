import type { LiveEditor } from "@fwmd/editor/vscode-api";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in for the vscode module: the text editors and their four events.
const h = vi.hoisted(() => {
  const emitter = () => {
    const listeners = new Set<(e?: unknown) => void>();
    return {
      event: (l: (e?: unknown) => void) => {
        listeners.add(l);
        return { dispose: () => void listeners.delete(l) };
      },
      fire: (e?: unknown) => {
        for (const l of listeners) l(e);
      },
      dispose: () => listeners.clear(),
    };
  };
  return {
    emitter,
    active: emitter(),
    selection: emitter(),
    ranges: emitter(),
    visible: emitter(),
    state: { active: undefined as unknown },
  };
});

vi.mock("vscode", () => ({
  EventEmitter: class {
    #e = h.emitter();
    event = this.#e.event;
    fire = this.#e.fire;
    dispose = this.#e.dispose;
  },
  window: {
    get activeTextEditor() {
      return h.state.active;
    },
    onDidChangeActiveTextEditor: h.active.event,
    onDidChangeTextEditorSelection: h.selection.event,
    onDidChangeTextEditorVisibleRanges: h.ranges.event,
    onDidChangeVisibleTextEditors: h.visible.event,
  },
}));

import { Editors, type EditorView } from "./editors.ts";

const live = (name: string, column = 1, caret = 0): LiveEditor =>
  ({
    document: { uri: { toString: () => `file:///${name}` }, version: 1 },
    documentVersion: 1,
    selection: { active: { line: 0, character: caret }, isEmpty: true },
    visibleRanges: [{ start: { line: 0 }, end: { line: 3 } }],
    viewColumn: column,
  }) as unknown as LiveEditor;

function fakeApi() {
  const events = {
    visible: h.emitter(),
    active: h.emitter(),
    selection: h.emitter(),
    ranges: h.emitter(),
  };
  const state = { visible: [] as LiveEditor[], active: undefined as LiveEditor | undefined };
  const reveals: string[] = [];
  const api = {
    apiVersion: 1,
    get visibleLiveEditors() {
      return state.visible;
    },
    getActiveLiveEditor: () => state.active,
    onDidChangeVisibleLiveEditors: events.visible.event,
    onDidChangeActiveLiveEditor: events.active.event,
    onDidChangeLiveEditorSelection: events.selection.event,
    onDidChangeLiveEditorVisibleRanges: events.ranges.event,
    revealRange: async (uri: { toString(): string }) => {
      reveals.push(uri.toString());
      return state.visible.some((e) => e.document.uri.toString() === uri.toString());
    },
  };
  return { api, events, state, reveals };
}

const name = (v: EditorView | undefined) => v?.document.uri.toString();

describe("Editors", () => {
  beforeEach(() => {
    h.state.active = undefined;
  });

  it("answers with the text editor, else the Rich editor", () => {
    const { api, state } = fakeApi();
    const editors = new Editors();
    state.active = live("a.fw.md");
    expect(editors.active()).toBeUndefined();
    editors.attach(api);
    expect(name(editors.active())).toBe("file:///a.fw.md");
    expect(editors.active()?.selections).toHaveLength(1);
    const text = { document: { uri: { toString: () => "file:///t.txt" } } };
    h.state.active = text;
    expect(editors.active()).toBe(text);
  });

  it("ignores an FWMD without live editors, as 0.2.0", async () => {
    const editors = new Editors();
    editors.attach({ apiVersion: 1, registerWritingSystems() {} });
    editors.attach(undefined);
    expect(editors.active()).toBeUndefined();
    expect(editors.live()).toEqual([]);
    expect(await editors.reveal({} as never, {} as never)).toBe(false);
  });

  it("tells of editors already there when it attaches, and of new ones after", () => {
    const { api, state, events } = fakeApi();
    state.visible = [live("a.md")];
    state.active = state.visible[0];
    const editors = new Editors();
    const seen: string[] = [];
    editors.onDidChangeVisible(() => seen.push("visible"));
    editors.onDidChangeVisibleRanges((v) => seen.push(`ranges ${name(v)}`));
    editors.onDidChangeActive((v) => seen.push(`active ${name(v)}`));
    editors.attach(api);
    expect(seen).toEqual(["visible", "ranges file:///a.md", "active file:///a.md"]);
    seen.length = 0;
    state.visible = [...state.visible, live("b.md", 2)];
    events.visible.fire(state.visible);
    expect(seen).toEqual(["visible", "ranges file:///b.md"]);
    editors.attach(api);
    expect(seen).toHaveLength(2);
  });

  it("says nothing of the Rich editor becoming inactive while a text editor is active", () => {
    const { api, events } = fakeApi();
    const editors = new Editors();
    editors.attach(api);
    const seen: (string | undefined)[] = [];
    editors.onDidChangeActive((v) => seen.push(name(v)));
    h.state.active = { document: { uri: { toString: () => "file:///t.txt" } } };
    events.active.fire(undefined);
    expect(seen).toEqual([]);
    h.state.active = undefined;
    events.active.fire(undefined);
    expect(seen).toEqual([undefined]);
  });

  it("passes on both kinds of caret, and knows which Rich editor is active", () => {
    const { api, state, events } = fakeApi();
    const editors = new Editors();
    editors.attach(api);
    state.active = live("a.md", 1);
    const seen: EditorView[] = [];
    editors.onDidChangeSelection((v) => seen.push(v));
    events.selection.fire(live("a.md", 1, 4));
    events.selection.fire(live("a.md", 2));
    h.selection.fire({ textEditor: { document: {} }, selections: [] });
    expect(seen.map((v) => v.live)).toEqual([true, true, undefined]);
    expect(editors.isActive(seen[0] as EditorView)).toBe(true);
    expect(editors.isActive(seen[1] as EditorView)).toBe(false);
  });

  it("reveals in a Rich editor that shows the file, and stops after detach", async () => {
    const { api, state, events } = fakeApi();
    state.visible = [live("a.md")];
    const editors = new Editors();
    editors.attach(api);
    const uri = state.visible[0]?.document.uri as never;
    expect(await editors.reveal(uri, {} as never)).toBe(true);
    const seen: unknown[] = [];
    editors.onDidChangeSelection((v) => seen.push(v));
    editors.detach();
    events.selection.fire(live("a.md"));
    expect(seen).toEqual([]);
    expect(await editors.reveal(uri, {} as never)).toBe(false);
  });

  it("reports and forwards live decorations on FWMD 0.8.0+, swallows errors, and no-ops without them", () => {
    const editors = new Editors();
    const uri = { toString: () => "file:///a.fw.md" } as never;
    const ranges = [
      { range: {} as never, style: "box" as const, color: "editorWarning.foreground" },
    ];

    expect(editors.hasLiveDecorations()).toBe(false);
    editors.setLiveDecorations(uri, "vern.marks", ranges);

    // FWMD 0.7 without setDecorations still attaches and no-ops cleanly.
    const old = fakeApi();
    editors.attach(old.api);
    expect(editors.hasLiveDecorations()).toBe(false);
    editors.setLiveDecorations(uri, "vern.marks", ranges);

    // FWMD 0.8.0 with setDecorations forwards with `this` preserved.
    const calls: { self: unknown; uri: unknown; owner: string; ranges: unknown }[] = [];
    const next = fakeApi();
    const v08 = {
      ...next.api,
      setDecorations(this: unknown, u: unknown, owner: string, r: unknown) {
        calls.push({ self: this, uri: u, owner, ranges: r });
      },
    };
    editors.attach(v08);
    expect(editors.hasLiveDecorations()).toBe(true);
    editors.setLiveDecorations(uri, "vern.marks", ranges);
    expect(calls).toEqual([{ self: v08, uri, owner: "vern.marks", ranges }]);

    // Thrown errors from FWMD are swallowed.
    const boom = fakeApi();
    editors.attach({
      ...boom.api,
      setDecorations() {
        throw new Error("disposed");
      },
    });
    expect(editors.hasLiveDecorations()).toBe(true);
    expect(() => editors.setLiveDecorations(uri, "vern.marks", ranges)).not.toThrow();

    // Detach turns live decorations back into a no-op.
    editors.detach();
    expect(editors.hasLiveDecorations()).toBe(false);
    expect(() => editors.setLiveDecorations(uri, "vern.marks", [])).not.toThrow();
  });
});
