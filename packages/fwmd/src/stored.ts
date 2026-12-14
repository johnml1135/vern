// FieldWorks' stored paragraphs (as the .fwdata spells them) -> fwmd blocks and Guide text.
import { fenceBlockFromLines } from "./fences.ts";
import { classifyDestination } from "./links.ts";
import {
  type Block,
  type Paragraph,
  type Project,
  type Props,
  projectTag,
  type Run,
} from "./model.ts";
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

/**
 * A stored run's writing-system id as FWMD spells it: the analysis language of a Guide is its unmarked text, the
 * vernacular is `.v`, any other id is its tag. FieldWorks ids are the project's; the tag is what the file says.
 */
export function runLanguage(project: Project, id: string): Pick<Run, "ws" | "via"> {
  if (id === project.analysis) return { ws: "" };
  const ws = projectTag(project, id);
  return id === project.vernacular ? { ws, via: "v" } : { ws };
}

function runFromStored(r: StoredRun, project: Project): Run {
  const out: Run = { text: r.text, ...runLanguage(project, r.ws) };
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

export function fromStored(p: StoredParagraph, project: Project): Paragraph {
  const out: Paragraph = { style: p.style ?? "Normal" };
  if (p.props && Object.keys(p.props).length > 0) out.props = { ...p.props };
  const runs = p.runs.map((r) => runFromStored(r, project));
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
  project: Project,
  tableStyles = GDR_TABLE_STYLES,
): Block[] {
  const blocks: Block[] = [];
  let pending: Paragraph[] = [];
  const flush = () => {
    blocks.push(...fromParagraphs(pending, "", styleNames(tableStyles)));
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
    pending.push(fromStored(p, project));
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
      runs: [{ text: guideHeading(it), ws: "" }],
    });
    blocks.push(...blocksFromStored(it.paragraphs, project));
  }
  return serialize(
    {
      frontMatter: null,
      analysis: projectTag(project, project.analysis),
      vernacular: projectTag(project, project.vernacular),
      blocks,
      findings: [],
    },
    { project: { ...project, tableStyles: GDR_TABLE_STYLES }, tableStyles: GDR_TABLE_STYLES },
  );
}
