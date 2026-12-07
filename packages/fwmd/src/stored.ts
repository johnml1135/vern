// FieldWorks' stored paragraphs (as the .fwdata spells them) -> fwmd blocks and Guide text.
import { fenceBlockFromLines } from "./fences.ts";
import { classifyDestination } from "./links.ts";
import type { Block, Paragraph, Project, Props, Run } from "./model.ts";
import { fromParagraphs, styleNames } from "./paragraphs.ts";
import { serialize } from "./write.ts";

/** A run as `.fwdata` stores it: `attrs` holds the Run's own attributes (`bold`, `namedStyle`, `externalLink`, ...). */
export interface StoredRun {
  ws: string;
  text: string;
  attrs?: Record<string, string>;
}
export interface StoredParagraph {
  style?: string;
  props?: Record<string, string>;
  runs: StoredRun[];
}

/** The FieldWorks standard table styles Motif writes the Guide's tables. */
export const GDR_TABLE_STYLES = { header: "Table Header", row: "Table Row" } as const;

function runFromStored(r: StoredRun): Run {
  const out: Run = { text: r.text, ws: r.ws };
  const props: Props = {};
  for (const [k, v] of Object.entries(r.attrs ?? {})) {
    if (k === "externalLink") continue;
    props[k === "namedStyle" ? "s133" : k] = v;
  }
  const link = r.attrs?.externalLink;
  if (link) {
    if (/^silfw:\/\//i.test(link)) {
      const d = classifyDestination(link);
      if (d.guid) {
        out.link = { guid: d.guid };
        if (d.tool) out.link.tool = d.tool;
        if (d.tag) out.link.tag = d.tag;
        if (d.database) out.link.database = d.database;
      }
    } else out.objData = `\u0004${link}`;
  }
  if (Object.keys(props).length > 0) out.props = props;
  return out;
}

export function fromStored(p: StoredParagraph): Paragraph {
  const out: Paragraph = { style: p.style ?? "Normal" };
  if (p.props && Object.keys(p.props).length > 0) out.props = { ...p.props };
  const runs = p.runs.map(runFromStored);
  if (runs.length > 0) out.runs = runs;
  return out;
}

const plainText = (p: StoredParagraph) => p.runs.map((r) => r.text).join("");
const FENCE_OPEN = /^```(motif-query|motif-claim|motif-show)\s*$/;

/**
 * Blocks of a stored discussion. A Guide fence is stored as one paragraph per line, from
 * "```motif-query" to "```"; those lines become one FenceBlock, the rest go through the style grouping.
 */
export function blocksFromStored(
  paragraphs: StoredParagraph[],
  analysis: string,
  tableStyles = GDR_TABLE_STYLES,
): Block[] {
  const blocks: Block[] = [];
  let pending: Paragraph[] = [];
  const flush = () => {
    blocks.push(...fromParagraphs(pending, analysis, styleNames(tableStyles)));
    pending = [];
  };
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i] as StoredParagraph;
    const open = FENCE_OPEN.exec(plainText(p));
    if (open) {
      let close = -1;
      for (let j = i + 1; j < paragraphs.length; j++) {
        if (plainText(paragraphs[j] as StoredParagraph).trimEnd() === "```") {
          close = j;
          break;
        }
      }
      if (close > 0) {
        flush();
        const body = paragraphs.slice(i + 1, close).map(plainText);
        blocks.push(fenceBlockFromLines(open[1] as "motif-query", body));
        i = close;
        continue;
      }
    }
    pending.push(fromStored(p));
  }
  flush();
  return blocks;
}

export interface GuideSectionSource {
  abbreviation: string;
  title: string;
  /** 1 = part, 2 = section. */
  level: 1 | 2;
  paragraphs: StoredParagraph[];
}

/** The heading text of a Guide item: `GDR-12 Nasal assimilation`. */
export const guideHeading = (s: { abbreviation: string; title: string }): string =>
  s.abbreviation ? `${s.abbreviation} ${s.title}` : s.title;

/** Writes Guide items (a part and/or its sections) as one canonical fwmd file with the project's writing systems. */
export function guideText(items: GuideSectionSource[], project: Project): string {
  const blocks: Block[] = [];
  for (const it of items) {
    blocks.push({
      kind: "heading",
      level: it.level,
      runs: [{ text: guideHeading(it), ws: project.analysis }],
    });
    blocks.push(...blocksFromStored(it.paragraphs, project.analysis));
  }
  return serialize(
    {
      frontMatter: null,
      analysis: project.analysis,
      vernacular: project.vernacular,
      blocks,
      findings: [],
    },
    { project: { ...project, tableStyles: GDR_TABLE_STYLES }, tableStyles: GDR_TABLE_STYLES },
  );
}
