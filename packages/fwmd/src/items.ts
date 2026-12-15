// The items of a block: the paragraphs whose inline text is runs. One order, shared by the reader and the writer.
import type { Block, Item } from "./model.ts";

export function itemsOf(b: Block): Item[] {
  switch (b.kind) {
    case "paragraph":
    case "heading":
    case "quote":
      return [b];
    case "list":
      return b.items;
    case "div":
      return b.paragraphs;
    case "example":
      return b.children.filter((k) => k.kind === "paragraph");
    default:
      return [];
  }
}
