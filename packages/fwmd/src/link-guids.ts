import type { Block, FwmdDocument, Run } from "./model.ts";

const runsOf = (b: Block): Run[][] => {
  switch (b.kind) {
    case "paragraph":
    case "heading":
    case "quote":
      return [b.runs];
    case "list":
      return b.items.map((i) => i.runs);
    case "div":
      return b.paragraphs.map((p) => p.runs);
    case "table":
      return [...b.header, ...b.rows.flat()];
    case "gloss":
      return [];
    case "example":
      return b.children.flatMap((c) => (c.kind === "paragraph" ? [c.runs] : []));
    case "fence":
      return [];
  }
};

/** The FieldWorks guids the links of one block name, in order, once each. */
export function blockLinkGuids(block: Block): string[] {
  // Case-insensitive, the key the host's references use.
  const seen = new Map<string, string>();
  for (const runs of runsOf(block)) {
    for (const r of runs) {
      const g = r.link?.guid;
      if (g && !seen.has(g.toLowerCase())) seen.set(g.toLowerCase(), g);
    }
  }
  return [...seen.values()];
}

/** Every guid a document's links name, once each. */
export function documentLinkGuids(doc: FwmdDocument): string[] {
  const seen = new Map<string, string>();
  for (const g of doc.blocks.flatMap(blockLinkGuids))
    if (!seen.has(g.toLowerCase())) seen.set(g.toLowerCase(), g);
  return [...seen.values()];
}
