// The live results of the document's `motif-query` blocks. The host runs them (the Guide's own runner) and the page
// draws them in the query widget, keyed by the line the fence starts on.
import { StateEffect, StateField, type Transaction } from "@codemirror/state";
import type { GuideQueryResult } from "@vern/ui/host";

export type QueryResults = ReadonlyMap<number, GuideQueryResult>;

export const setQueryResults = StateEffect.define<QueryResults>();

/** Keeps each result on its fence when lines are inserted or removed above it; a fence that is gone loses its result. */
export function remapLines<T>(value: ReadonlyMap<number, T>, tr: Transaction): Map<number, T> {
  const before = tr.startState.doc;
  const out = new Map<number, T>();
  for (const [line, result] of value) {
    if (line + 1 > before.lines) continue;
    const moved = tr.changes.mapPos(before.line(line + 1).from, 1);
    out.set(tr.state.doc.lineAt(moved).number - 1, result);
  }
  return out;
}

export const queryResults = StateField.define<QueryResults>({
  create: () => new Map(),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setQueryResults)) return e.value;
    return tr.docChanged && value.size > 0 ? remapLines(value, tr) : value;
  },
});
