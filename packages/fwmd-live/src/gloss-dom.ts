// A gloss card as plain DOM (#360). The live editor builds a card for every gloss that scrolls into view; a React root
// per card attaches every event listener to its container and renders in two passes, which showed as long tasks on a
// Guide of some hundred glosses. This is the markup of the Guide preview's `Gloss` (packages/ui GuideView) element for
// element; gloss-widget.test.ts renders both and compares them, so the two cannot drift.

import {
  analyseGloss,
  type FwmdDocument,
  findWritingSystem,
  type GlossBlock,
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

/** The gloss `block` of the one-block `doc`, numbered `label`; the same element the preview draws. */
export function glossElement(
  block: GlossBlock,
  doc: FwmdDocument,
  systems: Systems,
  label: string | undefined,
): HTMLElement {
  const { alignment } = analyseGloss(block, doc);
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
  const defaults = { vernacular: doc.vernacular, analysis: doc.analysis };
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
