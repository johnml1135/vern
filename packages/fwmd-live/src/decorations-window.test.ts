import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain module shared with the browser harness
import { largeDoc } from "../harness/large-doc.mjs";
import { liveConfig } from "./config.ts";
import {
  buildDecorations,
  focused,
  livePreview,
  liveStats,
  revealSpec,
  setWindow,
  windowAround,
  windowNeedsMove,
  windowOf,
} from "./decorations.ts";
import { fwmdMarkdown } from "./lezer.ts";
import { queryResults } from "./queries.ts";

const make = (doc: string) =>
  EditorState.create({
    doc,
    extensions: [fwmdMarkdown(), liveConfig, focused, queryResults, livePreview],
  });

/** The `[from, to, kind]` of every decoration in the state's preview set. */
function spans(state: EditorState): string[] {
  const out: string[] = [];
  for (const v of state.facet(EditorView.decorations)) {
    if (typeof v === "function") continue;
    v.between(0, state.doc.length, (from, to, value) => {
      out.push(`${from}-${to}-${value.spec.class ?? ""}-${value.spec.widget ? "w" : ""}`);
    });
  }
  return out;
}

const guide = largeDoc(300_000);

describe("decoration window", () => {
  it("decorates what is inside the window the same as the whole-document build, and nothing outside it", () => {
    const state = make(guide);
    ensureSyntaxTree(state, state.doc.length, 60_000);
    const win = windowAround(state.doc, 100_000, 110_000, 40);
    const full = buildDecorations(state).set;
    const part = buildDecorations(state, win).set;
    const list = (set: typeof full, a: number, b: number) => {
      const o: string[] = [];
      set.between(a, b, (f, t, v) => {
        o.push(`${f}-${t}-${v.spec.class ?? ""}-${v.spec.widget ? "w" : ""}`);
      });
      return o;
    };
    // The window's inside matches the full build, bar the decorations of constructs that straddle its edge.
    const inside = list(part, win.from + 2000, win.to - 2000);
    expect(inside.length).toBeGreaterThan(50);
    const wanted = new Set(list(full, win.from + 2000, win.to - 2000));
    expect(inside.filter((s) => !wanted.has(s))).toEqual([]);
    expect(inside.length).toBe(wanted.size);
    // Nothing is built far outside it.
    expect(list(part, 0, win.from - 2000)).toEqual([]);
    expect(list(part, win.to + 2000, state.doc.length)).toEqual([]);
    expect(list(full, 0, state.doc.length).length).toBeGreaterThan(
      4 * list(part, 0, state.doc.length).length,
    );
  });

  it("never cuts a field: the window starts at its opening fence and ends at its closing fence", () => {
    const text = `${"filler\n".repeat(30)}::: {field=discussion}\n${"in the field\n".repeat(60)}:::\n${"after\n".repeat(30)}`;
    const doc = EditorState.create({ doc: text }).doc;
    const inField = doc.line(60).from;
    const win = windowAround(doc, inField, inField, 3);
    expect(doc.sliceString(win.from, win.from + 3)).toBe(":::");
    expect(doc.sliceString(win.from, win.to).trimEnd().endsWith(":::")).toBe(true);
    // A window outside any field stays where it was asked for.
    const plain = windowAround(doc, doc.line(2).from, doc.line(4).from, 1);
    expect(plain.from).toBe(doc.line(1).from);
    expect(plain.to).toBe(doc.line(5).to);
  });

  it("moves the window with the setWindow effect and keeps it on the same text when lines are inserted above", () => {
    let state = make(guide);
    const far = windowAround(state.doc, 200_000, 205_000, 20);
    state = state.update({ effects: setWindow.of(far) }).state;
    expect(spans(state).length).toBeGreaterThan(20);
    const before = spans(state).length;
    state = state.update({ changes: { from: 0, insert: "inserted\n\n" } }).state;
    expect(spans(state).length).toBeGreaterThanOrEqual(before - 3);
    expect(spans(state).length).toBeLessThanOrEqual(before + 3);
  });
});

describe("a reveal (a Problems click, #424)", () => {
  it("moves the decorated window to the target in its own transaction, so no later window move follows the scroll", () => {
    const base = make(guide);
    const line = base.doc.lines - 40;
    const target = base.doc.line(line);
    // Before: the window is around the top, far from the target, so the watcher would move it after the scroll.
    expect(windowNeedsMove(base.doc, { from: target.from, to: target.to }, windowOf(base))).toBe(
      true,
    );
    const state = base.update(revealSpec(base, { line: line - 1, character: 0 })).state;
    const win = windowOf(state);
    expect(win.from).toBeLessThanOrEqual(target.from);
    expect(win.to).toBeGreaterThanOrEqual(target.to);
    expect(state.selection.main.head).toBe(target.from);
    // A viewport of a screenful around the target is inside the window and not near its edges: nothing left to move.
    const vp = { from: base.doc.line(line - 30).from, to: base.doc.line(line + 30).to };
    expect(windowNeedsMove(state.doc, vp, win)).toBe(false);
  });
});

describe("a document of about 1.5 MB", () => {
  // 5 MB took over three minutes to parse completely on a CI runner; the budget behaves the same at this size.
  const big = largeDoc(1_500_000);

  it("stays within the parse budget, says when the tree is partial, and never decorates beyond what was read", () => {
    const state = make(big);
    // A window at the far end cannot be parsed in 150 ms.
    const win = windowAround(state.doc, state.doc.length - 20_000, state.doc.length, 40);
    const t0 = performance.now();
    const first = buildDecorations(state, win, 1);
    const ms = performance.now() - t0;
    // A budget of 1 ms cannot reach the far end of 1.5 MB on any machine.
    expect(first.partial).toBe(true);
    // The budget, plus the time one more parse chunk and the decoration pass take, with CI headroom.
    expect(ms).toBeLessThan(1500);
    let found = 0;
    first.set.between(win.from, win.to, () => {
      found++;
    });
    // Decorations exist only where the tree reached: at most as many as a complete tree would give.
    const done = ensureSyntaxTree(state, state.doc.length, 120_000);
    expect(done).not.toBeNull();
    const after = buildDecorations(state, win);
    expect(after.partial).toBe(false);
    let total = 0;
    after.set.between(win.from, win.to, () => {
      total++;
    });
    expect(total).toBeGreaterThan(20);
    expect(found).toBeLessThan(total);
  }, 180_000);

  it("rebuilds after an edit from a window of 300 lines, not the whole document", () => {
    let state = make(big);
    ensureSyntaxTree(state, state.doc.length, 120_000);
    state = state.update({ changes: { from: 10, insert: "x" } }).state;
    const decorated = spans(state).length;
    const whole = buildDecorations(state);
    let all = 0;
    whole.set.between(0, state.doc.length, () => {
      all++;
    });
    expect(decorated).toBeLessThan(all / 50);
    const t0 = liveStats.rebuilds;
    state = state.update({ changes: { from: 12, insert: "y" } }).state;
    expect(liveStats.rebuilds).toBe(t0 + 1);
  }, 180_000);
});
