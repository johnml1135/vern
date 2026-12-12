import { EditorSelection, EditorState, type Transaction } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { continueList } from "./list-keymap.ts";

/** Runs Enter with the caret at `|` in `doc` and returns the text with the caret marked again. */
function enter(doc: string): { text: string; handled: boolean } {
  const at = doc.indexOf("|");
  let state = EditorState.create({
    doc: doc.replace("|", ""),
    selection: EditorSelection.cursor(at),
  });
  const handled = continueList({
    state,
    dispatch: (tr: Transaction) => {
      state = tr.state;
    },
  });
  const head = state.selection.main.head;
  return { text: `${state.doc.sliceString(0, head)}|${state.doc.sliceString(head)}`, handled };
}

describe("Enter in a list", () => {
  it("continues a bullet", () => {
    expect(enter("- one|")).toEqual({ text: "- one\n- |", handled: true });
    expect(enter("* one|")).toEqual({ text: "* one\n* |", handled: true });
  });
  it("counts up a numbered item and keeps its delimiter", () => {
    expect(enter("1. one|")).toEqual({ text: "1. one\n2. |", handled: true });
    expect(enter("9) nine|")).toEqual({ text: "9) nine\n10) |", handled: true });
  });
  it("keeps the indent of a nested item", () => {
    expect(enter("  - inner|")).toEqual({ text: "  - inner\n  - |", handled: true });
  });
  it("splits an item at the caret and carries the marker", () => {
    expect(enter("- ab|cd")).toEqual({ text: "- ab\n- |cd", handled: true });
  });
  it("ends the list on an empty item", () => {
    expect(enter("- one\n- |")).toEqual({ text: "- one\n|", handled: true });
  });
  it("continues a quote", () => {
    expect(enter("> said|")).toEqual({ text: "> said\n> |", handled: true });
  });
  it("leaves other lines to the default Enter", () => {
    expect(enter("plain|").handled).toBe(false);
    expect(enter("-not a bullet|").handled).toBe(false);
    expect(enter("|- one").handled).toBe(false);
  });
});
