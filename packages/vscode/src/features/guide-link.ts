// The link picker's items and the link text it inserts. No `vscode` import, so it is unit-tested directly.
// Read only: the items come from the project index and nothing is written to FieldWorks.
import type { ProjectIndex } from "@vern/fieldworks";
import { type FwmdDocument, type Project, serialize } from "@vern/fwmd";
import { guideNodes } from "./guide-source.ts";

export type LinkKind = "guide" | "lexicon" | "text" | "pos";

export interface LinkCandidate {
  kind: LinkKind;
  guid: string;
  /** The link text. */
  name: string;
  /** The writing system of `name`. */
  ws: string;
  /** Root path (form A) when the object has one; otherwise the link is written as `/objects/<guid>`. */
  path?: string;
  /** What the quick pick shows beside the name. */
  description: string;
}

const KIND_LABEL: Record<LinkKind, string> = {
  guide: "Guide",
  lexicon: "Lexicon",
  text: "Text",
  pos: "Part of speech",
};

/** The first non-empty form, preferring the given writing systems in order. */
function pick(
  str: Record<string, string>,
  prefer: string[],
): { ws: string; text: string } | undefined {
  for (const ws of [...prefer, ...Object.keys(str)]) {
    const text = str[ws];
    if (text) return { ws, text };
  }
  return undefined;
}

/**
 * Everything a draft may link to, in picker order: Guide sections, parts of speech, texts, then lexicon entries.
 * Guide items and parts of speech have no stable root path, so they link by GUID.
 */
export function linkCandidates(index: ProjectIndex, project: Project): LinkCandidate[] {
  const prefer = [project.analysis, project.vernacular];
  const out: LinkCandidate[] = [];
  const guide = index.guide();
  if (guide) {
    for (const n of guideNodes(guide, project.analysis)) {
      const it = guide.items.find((i) => i.id === n.id);
      const p = it && pick(it.name, [project.analysis]);
      if (!p) continue;
      out.push({
        kind: "guide",
        guid: n.id,
        name: p.text,
        ws: p.ws,
        description: [KIND_LABEL.guide, n.abbreviation].filter(Boolean).join(" "),
      });
    }
  }
  for (const text of index.texts()) {
    const p = pick(text.title, prefer);
    if (p)
      out.push({
        kind: "text",
        guid: text.id,
        name: p.text,
        ws: p.ws,
        path: `/texts/${p.text}`,
        description: KIND_LABEL.text,
      });
  }
  for (const id of index.entryIds()) {
    const e = index.entry(id);
    const p = e && pick(e.headword, [project.vernacular, project.analysis]);
    if (!e || !p) continue;
    const n = e.homograph && e.homograph > 0 ? `(${e.homograph})` : "";
    const gloss = e.senses[0]?.gloss;
    const g = gloss && pick(gloss, [project.analysis]);
    out.push({
      kind: "lexicon",
      guid: id,
      name: p.text,
      ws: p.ws,
      path: `/lexicon/${p.text}${n}`,
      description: [KIND_LABEL.lexicon, g?.text].filter(Boolean).join(" "),
    });
  }
  return out;
}

/** The fwmd link for a candidate, in the canonical form the writer produces (form A, or E without a path). */
export function linkMarkup(c: LinkCandidate, project: Project): string {
  const doc: FwmdDocument = {
    frontMatter: null,
    analysis: project.analysis,
    vernacular: project.vernacular,
    findings: [],
    blocks: [
      {
        kind: "paragraph",
        runs: [{ text: c.name, ws: c.ws, props: { s133: "Hyperlink" }, link: { guid: c.guid } }],
      },
    ],
  };
  const withObject: Project = {
    ...project,
    objects: [{ guid: c.guid, name: c.name, ...(c.path && { path: c.path }) }],
  };
  return serialize(doc, { project: withObject, mode: "inline" });
}
