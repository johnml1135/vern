// #330: a gloss card in the live editor carries the number the whole Guide gives it.
import { EditorState } from "@codemirror/state";
import { describe, expect, it, vi } from "vitest";

const parsed = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@vern/fwmd", async (importOriginal) => {
  const m = await importOriginal<typeof import("@vern/fwmd")>();
  return {
    ...m,
    parse: (...a: Parameters<typeof m.parse>) => {
      parsed.calls++;
      return m.parse(...a);
    },
  };
});

import { liveConfig } from "./config.ts";
import { buildDecorations, focused } from "./decorations.ts";
import { glossLabels, setGlossLabels } from "./labels.ts";
import { fwmdMarkdown } from "./lezer.ts";
import type { GuideBlockWidget } from "./widgets.ts";

const G = (id: string) => `\`\`\`{.gloss #${id}}\n\\tx-seh  ndapalita\n\\ft-en   'x'\n\`\`\``;
const BAD = "```{.gloss #bad}\n\\tx-seh  a b\n\\xx-en   c\n```";

/** A state with the host's gloss numbers (fence line -> label) as the page receives them. */
function stateWith(doc: string, given: [number, string][] = []): EditorState {
  const state = EditorState.create({
    doc,
    extensions: [focused, liveConfig, glossLabels, fwmdMarkdown()],
  });
  return given.length ? state.update({ effects: setGlossLabels.of(new Map(given)) }).state : state;
}

/** The label of each gloss widget, in document order; the caret sits on the first line so no gloss shows its source. */
function labelsOf(state: EditorState): (string | undefined)[] {
  const out: (string | undefined)[] = [];
  buildDecorations(state).set.between(0, state.doc.length, (_f, _t, deco) => {
    const w = deco.spec.widget as GuideBlockWidget | undefined;
    if (w && w.kind === "gloss") out.push(w.label);
  });
  return out;
}

/** The source each gloss widget draws, in document order. */
function sources(doc: string): string[] {
  const out: string[] = [];
  buildDecorations(stateWith(doc)).set.between(0, doc.length, (_f, _t, deco) => {
    const w = deco.spec.widget as GuideBlockWidget | undefined;
    if (w && w.kind === "gloss") out.push(w.source);
  });
  return out;
}

/** The zero-based line each fence of `id` opens on. */
const lineOf = (doc: string, id: string) =>
  doc.slice(0, doc.indexOf(`{.gloss #${id}}`)).split("\n").length - 1;

describe("gloss card numbers (#330, #264)", () => {
  const fm = "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n";
  const doc = `${fm}${G("a")}\n\n${BAD}\n\n${G("m1")}\n\n${G("z")}\n`;
  const given: [number, string][] = [
    [lineOf(doc, "a"), "1"],
    [lineOf(doc, "m1"), "2a"],
    [lineOf(doc, "z"), "3"],
  ];

  it("draws the numbers the host sent, by the line each fence opens on", () => {
    expect(labelsOf(stateWith(doc, given))).toEqual(["1", undefined, "2a", "3"]);
  });
  it("draws no number before the host's list arrives", () => {
    expect(labelsOf(stateWith(doc))).toEqual([undefined, undefined, undefined, undefined]);
  });
  it("keeps each number on its fence when lines are added above it, until the next list", () => {
    const state = stateWith(doc, given);
    const typed = state.update({ changes: { from: 0, insert: "a new line\n\n" } }).state;
    expect(labelsOf(typed)).toEqual(["1", undefined, "2a", "3"]);
    // Typing inside a fence's own text keeps it too.
    const inside = typed.update({
      changes: { from: typed.doc.toString().indexOf("ndapalita"), insert: "x" },
    }).state;
    expect(labelsOf(inside)).toEqual(["1", undefined, "2a", "3"]);
  });
  it("draws a gloss in a list item from its dedented source, so its tiers are read", () => {
    const d = `${fm}- Item:\n\n  ${G("in").split("\n").join("\n  ")}\n`;
    expect(sources(d)[0]).toBe(G("in"));
  });
  it("never calls the fwmd parser to build the decorations, on a build, a caret move or an edit", () => {
    const big = `${fm}${Array.from({ length: 400 }, (_, i) => `${G(`g${i}`)}\n\ntext ${i}\n`).join("\n")}`;
    const state = stateWith(big, [[lineOf(big, "g0"), "1"]]);
    parsed.calls = 0;
    buildDecorations(state);
    const moved = state.update({ selection: { anchor: big.length - 2 } }).state;
    buildDecorations(moved);
    buildDecorations(moved.update({ changes: { from: big.length, insert: "x" } }).state);
    expect(parsed.calls).toBe(0);
  });
});

describe("a card fence inside a list item (#390)", () => {
  it("still draws a card: the widget gets the fence without its indent and builds the element", () => {
    const doc = `- item\n\n  ${G("li").split("\n").join("\n  ")}\n\n  \`\`\`motif-claim\n  id: c1\n  \`\`\`\n\nafter\n`;
    const kinds: { kind: string; el: string | undefined }[] = [];
    buildDecorations(stateWith(doc)).set.between(0, doc.length, (_f, _t, deco) => {
      const w = deco.spec.widget as GuideBlockWidget | undefined;
      if (w?.kind)
        kinds.push({
          kind: w.kind,
          el: w.toDOM().querySelector("figure.vern-guide-gloss, section.vern-guide-card")?.tagName,
        });
    });
    expect(kinds).toEqual([
      { kind: "gloss", el: "FIGURE" },
      { kind: "fence", el: "SECTION" },
    ]);
  });
});
