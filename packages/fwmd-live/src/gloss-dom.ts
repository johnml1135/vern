// A gloss card as plain DOM (#360). The live editor builds a card for every gloss that scrolls into view; a React root
// per card attaches every event listener to its container and renders in two passes, which showed as long tasks on a
// Guide of some hundred glosses. This is the markup of the Guide preview's `Gloss` (packages/ui GuideView) element for
// element; gloss-widget.test.ts renders both and compares them, so the two cannot drift.

import {
  analyseGloss,
  findWritingSystem,
  type GlossBlock,
  parseTierLine,
  scanAttributes,
  tierTag,
  type WritingSystem,
} from "@vern/fwmd";

type Systems = Record<string, WritingSystem>;

const TIERS_BELOW = ["lt", "ft", "nt"];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | undefined>,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

/** One run of text in a writing system: its language, direction and font; U+2028 is a hard line break. */
function run(systems: Systems, ws: string, text: string): HTMLElement {
  const entry = findWritingSystem(systems, ws);
  const font = (entry?.font ?? "").replace(/["\\\p{Cc}]/gu, "");
  const span = el("span", {
    class: "vern-guide-run",
    lang: ws === "" ? undefined : ws,
    dir: entry?.direction,
    "data-ws": ws,
    style: font ? `font-family: "${font}", var(--vern-font)` : undefined,
  });
  text.split(" ").forEach((part, i) => {
    if (i > 0) span.append(document.createElement("br"));
    span.append(part);
  });
  return span;
}

/** The default languages of the document a gloss is in (`.v` and `.a`). */
export interface GlossDefaults {
  vernacular: string;
  analysis: string;
}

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

/** The gloss `block` numbered `label`; the same element the preview draws. */
export function glossElement(
  block: GlossBlock,
  defaults: GlossDefaults,
  systems: Systems,
  label: string | undefined,
): HTMLElement {
  const { alignment } = analyseGloss(block, defaults);
  const id = block.id ? { id: block.id } : {};
  if (!alignment) {
    const pre = el(
      "pre",
      { class: "vern-guide-gloss-invalid" },
      block.lines
        .map((l) =>
          l.marker === ""
            ? l.text
            : `\\${l.marker}${l.tag !== undefined ? `-${l.tag}` : ""}  ${l.text}`,
        )
        .join("\n"),
    );
    return el(
      "figure",
      {
        class: "vern-guide-gloss",
        "aria-label": "Interlinear gloss",
        "data-invalid": "true",
        ...id,
      },
      pre,
    );
  }
  const tagOf = (l: GlossBlock["lines"][number]) => tierTag(l, defaults) ?? "";
  const line = (marker: string) => block.lines.find((l) => l.marker === marker);
  const rowMarkers = ["tx", "mb", "ge", "ps"].filter((m) => line(m) !== undefined);
  const width = Math.max(
    1,
    alignment.words.reduce((n, w) => n + Math.max(1, w.morphs.length), 0),
  );
  const grid = el("div", {
    class: "vern-guide-interlinear-grid",
    style: `grid-template-columns: repeat(${width}, max-content)`,
  });
  const cell = (marker: string, text: string, col: number, span: number) => {
    const l = line(marker);
    grid.append(
      el(
        "span",
        {
          class: `vern-guide-il-cell vern-guide-il-${marker}`,
          "data-line": marker,
          style: `grid-row: ${rowMarkers.indexOf(marker) + 1}; grid-column: ${col + 1} / span ${span}`,
        },
        run(systems, l ? tagOf(l) : "", text),
      ),
    );
  };
  let at = 0;
  for (const w of alignment.words) {
    const morphs = Math.max(1, w.morphs.length);
    cell("tx", w.text, at, morphs);
    w.morphs.forEach((m, mi) => {
      cell("mb", m.mb, at + mi, 1);
      cell("ge", m.ge, at + mi, 1);
      if (m.ps !== undefined) cell("ps", m.ps, at + mi, 1);
    });
    at += morphs;
  }
  const figure = el("figure", {
    class: "vern-guide-gloss",
    "aria-label": "Interlinear gloss",
    ...id,
  });
  if (label) figure.append(el("span", { class: "vern-guide-gloss-number" }, `(${label})`));
  figure.append(grid);
  for (const l of block.lines)
    if (TIERS_BELOW.includes(l.marker))
      figure.append(
        el(
          "figcaption",
          { class: `vern-guide-il-${l.marker}`, "data-line": l.marker },
          run(systems, tagOf(l), l.text),
        ),
      );
  return figure;
}
