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
    case "interlinear":
      return b.lines.map((l) => l.runs);
    case "fence":
      return [];
  }
};

/** The FieldWorks guids the links of one block name, in order, once each. */
export function blockLinkGuids(block: Block): string[] {
  const seen = new Set<string>();
  for (const runs of runsOf(block)) for (const r of runs) if (r.link?.guid) seen.add(r.link.guid);
  return [...seen];
}

/** Every guid a document's links name, once each. */
export function documentLinkGuids(doc: FwmdDocument): string[] {
  return [...new Set(doc.blocks.flatMap(blockLinkGuids))];
}
