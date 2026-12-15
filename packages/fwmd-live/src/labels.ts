// The number of each gloss fence (`(1)`, `(2b)`). The host numbers them from its one read of the Guide (fwmd's own rule) and
// sends a list of fence line -> label; the page keeps it on the fences through edits until the next list arrives. The page
// never parses the document to number it: that parse took 31 s on a 5 MB Guide, on every key (#264).
import { StateEffect, StateField } from "@codemirror/state";
import { remapLines } from "./queries.ts";

export type GlossLabels = ReadonlyMap<number, string>;

export const setGlossLabels = StateEffect.define<GlossLabels>();

export const glossLabels = StateField.define<GlossLabels>({
  create: () => new Map(),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setGlossLabels)) return e.value;
    return tr.docChanged && value.size > 0 ? remapLines(value, tr) : value;
  },
});
