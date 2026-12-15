// The number of each gloss fence, from the host's one read of the Guide (#264). The live editor's page used to parse the
// whole document itself to number its examples (31 s on 5 MB, on every key). The numbering rule is fwmd's `numberExamples`;
// the page only draws what this says.
import { type FwmdDocument, type GlossBlock, numberExamples } from "@vern/fwmd";

/** The zero-based line a gloss fence opens on, and its label: `(1)`-style numbers without the brackets, `2b` for a member. */
export interface GlossLabel {
  line: number;
  label: string;
}

/** Each gloss block's label, in document order, with the line its fence starts on in `text` (the text that was read). */
export function glossLabelLines(
  document: Pick<FwmdDocument, "blocks">,
  text: string,
  /** For a whole-Guide export, the input line of each line of `text`; absent: the text is the input. */
  sourceLine: (line: number) => number = (l) => l,
): GlossLabel[] {
  const n = numberExamples(document);
  const found: { at: number; label: string }[] = [];
  const put = (g: GlossBlock, label: string | undefined) => {
    const at = g.range?.start;
    if (label !== undefined && at !== undefined) found.push({ at, label });
  };
  document.blocks.forEach((b, i) => {
    if (b.kind === "gloss") put(b, n.blocks[i]);
    else if (b.kind === "example")
      b.children.forEach((c, k) => {
        const letter = n.members[i]?.[k];
        if (c.kind === "gloss" && letter && n.blocks[i]) put(c, `${n.blocks[i]}${letter}`);
      });
    else if (b.kind === "list")
      for (const it of b.items) for (const g of it.glosses ?? []) put(g, n.inItems.get(g));
  });
  found.sort((a, b) => a.at - b.at);
  // One pass over the text for all of them: the offsets are in order.
  const out: GlossLabel[] = [];
  let line = 0;
  let pos = 0;
  for (const { at, label } of found) {
    const to = Math.min(at, text.length);
    while (pos < to) {
      const nl = text.indexOf("\n", pos);
      if (nl < 0 || nl >= to) break;
      line++;
      pos = nl + 1;
    }
    out.push({ line: sourceLine(line), label });
  }
  return out;
}
