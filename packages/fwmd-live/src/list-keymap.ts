// Enter in a list or quote carries the marker onto the new line, and Enter on an empty item ends the list: the part of
// @codemirror/lang-markdown's keymap this editor needs, without importing that package (it brings the HTML, CSS and
// JavaScript grammars for fenced code, about 138 KB the Guide never uses).
import {
  EditorSelection,
  type EditorState,
  type StateCommand,
  type Transaction,
} from "@codemirror/state";

/** Indent, then a bullet (`-`, `*`, `+`), a number (`1.` or `1)`) or quote marks (`>`), then the space after it. */
const MARKER = /^(\s*)(?:([-*+])|(\d{1,9})([.)])|((?:>\s?)+))(\s+|$)/;

interface Item {
  /** What starts the continued line. */
  next: string;
  /** Where the item's text starts on the current line. */
  contentFrom: number;
}

function itemAt(state: EditorState, pos: number): Item | undefined {
  const line = state.doc.lineAt(pos);
  const m = MARKER.exec(line.text);
  if (!m) return undefined;
  const [whole, indent = "", bullet, number, delim = "", quote, gap = " "] = m;
  const contentFrom = line.from + whole.length;
  if (pos < contentFrom) return undefined;
  if (quote) return { next: `${indent}${quote.trimEnd()} `.replace(/ +$/, " "), contentFrom };
  const space = gap === "" ? " " : gap;
  if (bullet) return { next: `${indent}${bullet}${space}`, contentFrom };
  return {
    next: `${indent}${Number.parseInt(number ?? "0", 10) + 1}${delim}${space}`,
    contentFrom,
  };
}

/** Continues the list item, or clears an empty one. Does nothing (returns false) off a list line or with a range selected. */
export const continueList: StateCommand = ({ state, dispatch }) => {
  if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
  const pos = state.selection.main.head;
  const item = itemAt(state, pos);
  if (!item) return false;
  const line = state.doc.lineAt(pos);
  const rest = state.sliceDoc(item.contentFrom, line.to);
  let tr: Transaction;
  if (rest.trim() === "" && pos === line.to) {
    // An empty item: Enter ends the list instead of starting another.
    tr = state.update({
      changes: { from: line.from, to: line.to, insert: "" },
      selection: EditorSelection.cursor(line.from),
      userEvent: "input",
      scrollIntoView: true,
    });
  } else {
    const insert = `\n${item.next}`;
    tr = state.update({
      changes: { from: pos, insert },
      selection: EditorSelection.cursor(pos + insert.length),
      userEvent: "input",
      scrollIntoView: true,
    });
  }
  dispatch(tr);
  return true;
};
