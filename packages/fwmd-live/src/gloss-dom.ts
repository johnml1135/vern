// Reading a gloss fence straight into a block (#360). The live editor builds a card for every gloss that scrolls into
// view, and the parser's full pass over one fence was half of what a card cost. The card itself is drawn from the
// shared element description (packages/ui guide-elements.ts), the one the Guide preview draws too.

import { analyseGloss, type GlossBlock, parseTierLine, scanAttributes } from "@vern/fwmd";
import type { GlossDefaults } from "@vern/ui/guide-elements";

/**
 * A plain, closed gloss fence read straight into a block, without the Guide parser's full pass over it (which was half
 * of what a card cost). Undefined for anything the parser must see: a fence inside a list or quote, an unclosed or
 * tilde fence, an id or attribute it would not accept, or a gloss with a problem to report (the preview shows a note
 * for a gloss the reader could not keep, which only the full parse can say).
 */
export function plainGloss(source: string, defaults: GlossDefaults): GlossBlock | undefined {
  const lines = source.split("\n");
  const open = /^(`{3,})\s*(\{.*)$/.exec(lines[0] ?? "");
  const close = lines[lines.length - 1];
  if (!open || lines.length < 2 || close === undefined || !/^`{3,}\s*$/.test(close))
    return undefined;
  if (close.trim().length < (open[1] ?? "").length) return undefined;
  const info = open[2] ?? "";
  const at = (open[0] ?? "").length - info.length;
  const attrs = scanAttributes(lines[0] ?? "", at, (lines[0] ?? "").length);
  if (!attrs.closed || !attrs.wellFormed || attrs.end !== (lines[0] ?? "").length) return undefined;
  if (!attrs.items.some((i) => i.kind === "class" && i.name === "gloss")) return undefined;
  const hash = attrs.items.find((i) => i.kind === "hash");
  const body = lines.slice(1, -1);
  // A fence line inside the body would have ended the block early.
  if (body.some((l) => /^`{3,}\s*$/.test(l))) return undefined;
  const block: GlossBlock = {
    kind: "gloss",
    lines: body.filter((l) => l.trim() !== "").map(parseTierLine),
  };
  if (hash) block.id = hash.name.replace(/^#/, "");
  const { problems } = analyseGloss(block, defaults);
  // The one-block parse has no front matter, so an undeclared tag is never reported there (the reader skips it too).
  return problems.every((p) => p.id === "fwmd.ws.undeclared") ? block : undefined;
}
