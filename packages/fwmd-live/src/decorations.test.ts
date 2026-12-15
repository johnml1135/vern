// #330: a gloss card in the live editor carries the number the whole Guide gives it.
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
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
  buildDecorations(state).between(0, doc.length, (_f, _t, deco) => {
    const w = deco.spec.widget as GuideBlockWidget | undefined;
    if (w && w.kind === "gloss") out.push(w.source);
  });
  return out;
}

function labels(doc: string): (string | undefined)[] {
  const state = EditorState.create({ doc, extensions: [focused, liveConfig, fwmdMarkdown()] });
  const out: (string | undefined)[] = [];
  const set = buildDecorations(state);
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
});
