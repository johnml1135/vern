// FieldWorks paragraphs <-> blocks. The conformance fixtures spell documents as flat styled paragraphs.
import type { Block, Cell, DivBlock, Item, Paragraph, Props, Run } from "./model.ts";

export interface StyleNames {
  heading: [string, string, string];
  bullet: string;
  numbered: string;
  quote: string;
  tableHeader?: string;
  tableRow?: string;
}

export const DEFAULT_STYLES: StyleNames = {
  heading: ["Heading 1", "Heading 2", "Heading 3"],
  bullet: "Bulleted List",
  numbered: "Numbered List",
  quote: "Block Quote",
};

export function styleNames(tableStyles?: { header: string; row: string }): StyleNames {
  return tableStyles
    ? { ...DEFAULT_STYLES, tableHeader: tableStyles.header, tableRow: tableStyles.row }
    : { ...DEFAULT_STYLES };
}

const isPlain = (r: Run) =>
  !r.props &&
  !r.link &&
  r.objData === undefined &&
  r.picture === undefined &&
  r.newPicture === undefined &&
  !r.extraAttrs &&
  !r.dir;

function mergeRuns(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    const last = out.at(-1);
    if (last && isPlain(last) && isPlain(r) && last.ws === r.ws && last.via === r.via)
      last.text += r.text;
    else out.push({ ...r });
  }
  return out;
}

function paragraph(style: string, item: Item, props?: Props): Paragraph {
  const p: Paragraph = { style };
  if (props && Object.keys(props).length > 0) p.props = { ...props };
  if (item.runs.length > 0) p.runs = item.runs.map((r) => ({ ...r }));
  else {
    p.typingWs = item.typingWs ?? "";
    if (item.typingVia) p.typingVia = item.typingVia;
  }
  return p;
}

export function joinCells(cells: Cell[], analysis: string): Run[] {
  const out: Run[] = [];
  cells.forEach((c, i) => {
    if (i > 0) out.push({ text: "\t", ws: analysis });
    out.push(...c.map((r) => ({ ...r })));
  });
  return mergeRuns(out);
}

/** Flattens blocks to the styled paragraphs FieldWorks stores. */
export function toParagraphs(
  blocks: Block[],
  analysis: string,
  styles: StyleNames = DEFAULT_STYLES,
): Paragraph[] {
  const out: Paragraph[] = [];
  for (const b of blocks) {
    switch (b.kind) {
      case "paragraph":
        out.push(paragraph("Normal", b));
        break;
      case "heading":
        out.push(paragraph(styles.heading[b.level - 1] ?? "Heading 1", b));
        break;
      case "list":
        for (const it of b.items)
          out.push(paragraph(b.ordered ? styles.numbered : styles.bullet, it));
        break;
      case "quote":
        out.push(paragraph(styles.quote, b));
        break;
      case "div":
        for (const p of b.paragraphs) out.push(paragraph(b.style, p, b.props));
        break;
      case "table": {
        const mk = (cells: Cell[], style: string): Paragraph => {
          const runs = joinCells(cells, analysis);
          if (runs.length === 0) return { style, typingWs: analysis };
          return { style, runs };
        };
        out.push(mk(b.header, styles.tableHeader ?? "Table Header"));
        for (const r of b.rows) out.push(mk(r, styles.tableRow ?? "Table Row"));
        break;
      }
      default:
        break; // gloss, example and fence blocks are Guide extensions with no FieldWorks paragraph
    }
  }
  return out;
}

function hasLineSeparator(runs: Run[]): boolean {
  return runs.some((r) => r.text.includes(" "));
}

/** Splits a table-row paragraph at tabs that are plain analysis text; null when it cannot be a row. */
function splitCells(p: Paragraph, analysis: string): Cell[] | null {
  if (!p.runs || p.runs.length === 0) return p.typingWs === analysis ? [[]] : null;
  if (hasLineSeparator(p.runs)) return null;
  const cells: Cell[] = [[]];
  for (const r of p.runs) {
    if (!r.text.includes("\t")) {
      cells.at(-1)?.push({ ...r });
      continue;
    }
    if (!(isPlain(r) && r.ws === analysis)) return null;
    const parts = r.text.split("\t");
    parts.forEach((t, i) => {
      if (i > 0) cells.push([]);
      if (t !== "") cells.at(-1)?.push({ text: t, ws: r.ws });
    });
  }
  return cells;
}

function sameProps(a: Props | undefined, b: Props | undefined): boolean {
  const ka = Object.keys(a ?? {});
  const kb = Object.keys(b ?? {});
  return ka.length === kb.length && ka.every((k) => a?.[k] === b?.[k]);
}

/** Groups styled paragraphs into the blocks the writer writes. */
export function fromParagraphs(
  paras: Paragraph[],
  analysis: string,
  styles: StyleNames = DEFAULT_STYLES,
): Block[] {
  const blocks: Block[] = [];
  const noProps = (p: Paragraph) => !p.props || Object.keys(p.props).length === 0;
  const item = (p: Paragraph): Item => ({
    runs: (p.runs ?? []).map((r) => ({ ...r })),
    ...(p.typingWs !== undefined ? { typingWs: p.typingWs } : {}),
    ...(p.typingVia ? { typingVia: p.typingVia } : {}),
  });
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i] as Paragraph;
    const runs = p.runs ?? [];
    const plainBlock = noProps(p);
    const hIdx = styles.heading.indexOf(p.style);
    if (plainBlock && hIdx >= 0 && runs.length > 0 && !hasLineSeparator(runs)) {
      blocks.push({ kind: "heading", level: (hIdx + 1) as 1 | 2 | 3, ...item(p) });
      continue;
    }
    if (plainBlock && (p.style === styles.bullet || p.style === styles.numbered)) {
      const ordered = p.style === styles.numbered;
      const last = blocks.at(-1);
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item(p));
      else blocks.push({ kind: "list", ordered, items: [item(p)] });
      continue;
    }
    if (plainBlock && p.style === styles.quote) {
      blocks.push({ kind: "quote", ...item(p) });
      continue;
    }
    if (plainBlock && styles.tableHeader && p.style === styles.tableHeader) {
      const header = splitCells(p, analysis);
      if (header?.some((c) => c.length > 0)) {
        const rows: Cell[][] = [];
        let k = i + 1;
        for (; k < paras.length; k++) {
          const q = paras[k] as Paragraph;
          if (!(noProps(q) && q.style === styles.tableRow)) break;
          const cells = splitCells(q, analysis);
          if (!cells || cells.length !== header.length) break;
          rows.push(cells);
        }
        blocks.push({ kind: "table", header, rows });
        i = k - 1;
        continue;
      }
    }
    if (plainBlock && p.style === "Normal") {
      blocks.push({ kind: "paragraph", ...item(p) });
      continue;
    }
    // A div holds a maximal run of paragraphs with the same style and properties.
    const div: DivBlock = {
      kind: "div",
      style: p.style,
      props: { ...(p.props ?? {}) },
      paragraphs: [item(p)],
    };
    while (i + 1 < paras.length) {
      const q = paras[i + 1] as Paragraph;
      if (q.style !== p.style || !sameProps(q.props, p.props)) break;
      div.paragraphs.push(item(q));
      i++;
    }
    blocks.push(div);
  }
  return blocks;
}
