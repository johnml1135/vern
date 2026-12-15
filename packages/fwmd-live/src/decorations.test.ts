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

import { exportExamples, numberExamples, parse } from "@vern/fwmd";
import { liveConfig } from "./config.ts";
import { buildDecorations, focused } from "./decorations.ts";
import { fwmdMarkdown } from "./lezer.ts";
import type { GuideBlockWidget } from "./widgets.tsx";

const G = (id: string) => `\`\`\`{.gloss #${id}}\n\\tx-seh  ndapalita\n\\ft-en   'x'\n\`\`\``;
const BAD = "```{.gloss #bad}\n\\tx-seh  a b\n\\xx-en   c\n```";

/** The label of each gloss widget, in document order; the caret sits on the first line so no gloss shows its source. */
/** The source each gloss widget draws, in document order. */
function sources(doc: string): string[] {
  const state = EditorState.create({ doc, extensions: [focused, liveConfig, fwmdMarkdown()] });
  const out: string[] = [];
  buildDecorations(state).set.between(0, doc.length, (_f, _t, deco) => {
    const w = deco.spec.widget as GuideBlockWidget | undefined;
    if (w && w.kind === "gloss") out.push(w.source);
  });
  return out;
}

function labels(doc: string): (string | undefined)[] {
  const state = EditorState.create({ doc, extensions: [focused, liveConfig, fwmdMarkdown()] });
  const out: (string | undefined)[] = [];
  const set = buildDecorations(state).set;
  set.between(0, doc.length, (_f, _t, deco) => {
    const w = deco.spec.widget as GuideBlockWidget | undefined;
    if (w && w.kind === "gloss") out.push(w.label);
  });
  return out;
}

describe("gloss card numbers (#330)", () => {
  const fm = "---\nfwmd: 1\nvernacular: seh\nanalysis: en\n---\n\n";
  it("numbers the cards in order, skips an invalid gloss, and letters a group's members", () => {
    const doc = `${fm}${G("a")}\n\n${BAD}\n\n::: {.example #grp}\n\n${G("m1")}\n\n${G("m2")}\n\n:::\n\n${G("z")}\n`;
    expect(labels(doc)).toEqual(["1", undefined, "2a", "2b", "3"]);
  });
  it("numbers a gloss in a list item with the rest", () => {
    const doc = `${fm}- Item:\n\n  ${G("in").split("\n").join("\n  ")}\n\n${G("after")}\n`;
    expect(labels(doc)).toEqual(["1", "2"]);
  });
  it("draws a gloss in a list item from its dedented source, so its tiers are read", () => {
    const doc = `${fm}- Item:\n\n  ${G("in").split("\n").join("\n  ")}\n`;
    expect(sources(doc)[0]).toBe(G("in"));
  });
  it("parses the document once, not on a caret move or a repeat build of the same text", () => {
    const doc = `${fm}${G("a")}\n\n${G("b")}\n\ntail\n`;
    const state = EditorState.create({ doc, extensions: [focused, liveConfig, fwmdMarkdown()] });
    parsed.calls = 0;
    buildDecorations(state);
    expect(parsed.calls).toBe(1);
    const moved = state.update({ selection: { anchor: doc.length - 2 } }).state;
    buildDecorations(moved);
    buildDecorations(moved.update({ selection: { anchor: 3 } }).state);
    expect(parsed.calls).toBe(1);
    buildDecorations(moved.update({ changes: { from: doc.length, insert: "x" } }).state);
    expect(parsed.calls).toBe(2);
  });
  it("the preview, the live cards and the Pandoc export number the same document alike", () => {
    const indent = (g: string, p: string) => g.split("\n").join(`\n${p}`);
    const quoted = G("c")
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n");
    const doc = `${fm}${G("a")}\n\n- Item:\n\n  ${indent(G("b"), "  ")}\n\n${quoted}\n\n::: {.example #grp}\n\n${G("m1")}\n\n${G("m2")}\n\n:::\n\n${G("d")}\n`;
    const preview = numberExamples(parse(doc));
    // Live: one label per card, in order; a group member's is the group's number and its letter.
    expect(labels(doc)).toEqual(["1", "2", "3", "4a", "4b", "5"]);
    // Preview: by id.
    expect(["a", "b", "c", "grp", "m1", "m2", "d"].map((id) => preview.byId.get(id))).toEqual([
      "1",
      "2",
      "3",
      "4",
      "4a",
      "4b",
      "5",
    ]);
    // Export: Pandoc counts the example items in order, one per top-level example, in a list item, in a quote or a group.
    const items = [...exportExamples(parse(doc)).matchAll(/^[ >]*\(@(\w+)\)$/gm)].map((m) => m[1]);
    expect(items).toEqual(["a", "b", "c", "grp", "d"]);
    expect(items.map((id, i) => [id, String(i + 1)])).toEqual(
      items.map((id) => [id, preview.byId.get(id as string)]),
    );
  });
});
