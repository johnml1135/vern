// The Guide preview's text, drawn by markdown-it-fwmd (#318): language, direction and font on spans and divs, gloss
// tables, example numbering and links to examples are the FWMD plugin's own HTML, not vern's. The preview keeps its
// React shell: this module only says which HTML belongs to which top-level block of the model, so the cards and the
// engine's checks can sit beside the blocks they are about.
//
// The one way to draw a Guide's text: the whole source goes through the plugin once (so example numbers count over
// the document), then the tokens of each top-level construct are rendered on their own and given to the model block
// that holds the construct's first line.

import type { Block, FwmdDocument } from "@vern/fwmd";
import MarkdownIt from "markdown-it";
import fwmd from "markdown-it-fwmd";
import { resolveWritingSystem } from "markdown-it-fwmd/ws";
import { sanitiseGuideHtml } from "./guide-sanitise.ts";

/** What the open FieldWorks project knows of a writing system the Guide does not declare. */
export interface ProjectWritingSystem {
  font?: string;
  direction?: "ltr" | "rtl";
}

/** The tags the project declares, matched to a span's `lang` without regard to case, like the Guide's own. */
export type ProjectWritingSystems = Record<string, ProjectWritingSystem>;

interface FwmdEnv {
  fwmd?: { offset: number; ws: Record<string, Record<string, string>> };
}

/** raw HTML in a Guide is text, never markup (the plugin's own default, said here so a change cannot slip in). */
const md = new MarkdownIt({ html: false }).use(fwmd);

// The project's writing systems fill the tags the front matter leaves out; a front matter entry wins per property.
let project: ProjectWritingSystems = {};
md.core.ruler.before("fwmd", "vern_project_writing_systems", (state) => {
  const ctx = (state.env as FwmdEnv).fwmd;
  if (!ctx) return;
  for (const [tag, p] of Object.entries(project)) {
    const key = tag.toLowerCase();
    const own = ctx.ws[key] ?? {};
    ctx.ws[key] = {
      ...(p.font ? { font: p.font } : {}),
      ...(p.direction ? { direction: p.direction } : {}),
      ...own,
    };
  }
});

/** The 0-based line of each offset of `text`, by binary search over the line starts. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}
function lineOf(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? 0) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * The HTML of every block of the document that is text (a `motif-*` fence is a card the shell draws, so it has none),
 * by block index. A block with no HTML is `undefined`. Needs the document the reader made (`source`).
 */
export function renderGuideBlocks(
  document: FwmdDocument,
  projectWritingSystems: ProjectWritingSystems = {},
): (string | undefined)[] {
  const out: (string | undefined)[] = document.blocks.map(() => undefined);
  const text = document.source?.text;
  if (text === undefined) return out;
  project = projectWritingSystems;
  const env: FwmdEnv = {};
  const tokens = md.parse(text, env);
  const offset = env.fwmd?.offset ?? 0;
  const starts = lineStarts(text);
  // Each block is found by the line of its first character; blocks are in source order.
  const blockLines = document.blocks.map((b: Block) =>
    b.range ? lineOf(starts, b.range.start) : undefined,
  );
  const owner = (line: number): number | undefined => {
    let found: number | undefined;
    blockLines.forEach((l, i) => {
      if (l !== undefined && l <= line) found = i;
    });
    return found;
  };
  // A top-level construct is a token at level 0 that opens one (nesting 1) or stands alone (0); what follows it up to
  // the next one (its children, its closing token, the example number the plugin adds) belongs to it.
  const groups = new Map<number, (typeof tokens)[number][]>();
  let current: (typeof tokens)[number][] | undefined;
  for (const t of tokens) {
    if (t.level === 0 && t.nesting !== -1 && t.map) {
      const at = owner(t.map[0] + offset);
      current = at === undefined ? undefined : (groups.get(at) ?? []);
      if (at !== undefined && current) groups.set(at, current);
    }
    current?.push(t);
  }
  for (const [at, ts] of groups) {
    if (document.blocks[at]?.kind === "fence") continue;
    // The plugin lets a Guide set attributes with `{...}`; only the allow-listed ones reach the page.
    out[at] = sanitiseGuideHtml(md.renderer.render(ts, md.options, env));
  }
  return out;
}

export { resolveWritingSystem };
