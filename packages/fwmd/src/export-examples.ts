// Export for other tools (#333): the Guide's numbered examples written as Pandoc example lists, so Pandoc, Word and
// LaTeX number them the same way and a pointer to one stays a pointer.
import { numberExamples } from "./gloss.ts";
import type { Block, FwmdDocument, Range0 } from "./model.ts";

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** A label Pandoc can point to: letters, digits, `_` and `-`. */
const pointable = (id: string | undefined): id is string => id !== undefined && /^[\w-]+$/.test(id);

/**
 * The document as Pandoc Markdown with its examples as example lists. A valid gloss, or group, anywhere at its own
 * level (at the top, in a list item, in a quote) is `(@id)` followed by its fence, indented under it, so Pandoc counts
 * them in the order the Guide does. A link written `[(2)](#id)` to one of them is `(@id)`, which Pandoc resolves to the
 * same number, when the example comes first and its id is a Pandoc label (letters, digits, `_`, `-`); otherwise the
 * pointer is the plain number text. A pointer to a member of a group is its plain number (`(2b)`): Pandoc numbers
 * items, not letters. Everything else is the source, byte for byte, except that the front matter loses its `fwmd:` key.
 */
export function exportExamples(doc: FwmdDocument): string {
  const src = doc.source;
  if (!src) throw new Error("exportExamples needs a document the reader made");
  const n = numberExamples(doc);
  const edits: Edit[] = [];
  const lineStart = (at: number) => src.text.lastIndexOf("\n", at - 1) + 1;
  /** Ids of the examples written as `(@id)`, with where their item starts. */
  const items = new Map<string, number>();
  const text = (r: Range0) => src.text.slice(r.start, r.end);
  /** The text before the fence on its line, when it is only indent and quote marks. */
  const prefix = (r: Range0): string | undefined => {
    const pad = src.text.slice(lineStart(r.start), r.start);
    return /^[ \t>]*$/.test(pad) ? pad : undefined;
  };
  /** An example item whose body is `body(pad)`: the label, a blank line, then the body indented four spaces under the prefix. */
  const item = (r: Range0, id: string | undefined, body: (indentPad: string) => string) => {
    const pad = prefix(r);
    if (pad === undefined) return;
    const blank = pad.trimEnd();
    edits.push({
      ...r,
      text: `${pointable(id) ? `(@${id})` : "(@)"}\n${blank}\n${pad}    ${body(`${pad}    `)}`,
    });
    if (pointable(id)) items.set(id, r.start);
  };
  const reindent = (r: Range0) =>
    text(r)
      .split(`\n${prefix(r) ?? ""}`)
      .join(`\n${prefix(r) ?? ""}    `);
  doc.blocks.forEach((b: Block, i) => {
    if (b.kind === "list") {
      for (const it of b.items)
        for (const g of it.glosses ?? [])
          if (n.inItems.get(g) && g.range) item(g.range, g.id, () => reindent(g.range as Range0));
    } else if (b.kind === "gloss" && n.blocks[i] && b.range) {
      item(b.range, b.id, () => reindent(b.range as Range0));
    } else if (b.kind === "example" && n.blocks[i] && b.range) {
      const members = b.children.flatMap((c, k) => {
        const letter = n.members[i]?.[k];
        return c.kind === "gloss" && letter && c.range ? [`${letter}.\n\n${text(c.range)}`] : [];
      });
      item(b.range, b.id, (pad) =>
        members
          .join("\n\n")
          .split("\n")
          .map((l, k) => (k === 0 || l === "" ? l : pad + l))
          .join("\n"),
      );
    }
  });
  for (const ref of src.exampleRefs) {
    const num = n.byId.get(ref.id);
    if (!num) continue;
    const at = items.get(ref.id);
    edits.push({
      start: ref.start,
      end: ref.end,
      text: at !== undefined && at < ref.start ? `(@${ref.id})` : `(${num})`,
    });
  }
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const e of edits) {
    if (e.start < at) continue;
    out += src.text.slice(at, e.start) + e.text;
    at = e.end;
  }
  out += src.text.slice(at);
  // The result is Pandoc Markdown, no longer FWMD: without its `fwmd:` key no reader takes it for a Guide.
  out = out.replace(/^(---\n(?:(?!---\n)[\s\S])*?)fwmd:[^\n]*\n/, "$1");
  // Front matter that held only that key is now empty: drop the block.
  out = out.replace(/^---\n---\n\n?/, "");
  return src.eol === "\r\n" ? out.replace(/\n/g, "\r\n") : out;
}
