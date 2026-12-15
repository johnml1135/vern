// The link picker's items and the link text it inserts. No `vscode` import, so it is unit-tested directly.
// Read only: the items come from the project index and nothing is written to FieldWorks.
import type { ProjectIndex } from "@vern/fieldworks";
import { type FwmdDocument, type Project, projectTag, runLanguage, serialize } from "@vern/fwmd";
import { guideNodes } from "./guide-source.ts";

export type LinkKind = "guide" | "lexicon" | "text";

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

/** The most items one picker request returns; a large lexicon is searched, not listed. */
export const LINK_LIMIT = 200;

const cache = new WeakMap<ProjectIndex, { items: LinkCandidate[]; keys: string[] }>();

/** What a query and a candidate are compared on: NFC, so FieldWorks' NFD and typed NFC match; case folded. */
const searchKey = (s: string) => s.normalize("NFC").toLowerCase();

/** Guide sections, texts and lexicon entries of an index, built once per index. Guide items link by GUID. */
function allCandidates(
  index: ProjectIndex,
  project: Project,
): { items: LinkCandidate[]; keys: string[] } {
  const hit = cache.get(index);
  if (hit) return hit;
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
  const texts = index.texts().flatMap((t) => {
    const p = pick(t.title, prefer);
    return p ? [{ id: t.id, ...p }] : [];
  });
  const titleCount = new Map<string, number>();
  for (const t of texts) titleCount.set(t.text, (titleCount.get(t.text) ?? 0) + 1);
  for (const t of texts) {
    // Texts that share a title get eight GUID digits, as the path rules say for siblings.
    const suffix = (titleCount.get(t.text) ?? 0) > 1 ? `(${t.id.slice(0, 8).toLowerCase()})` : "";
    out.push({
      kind: "text",
      guid: t.id,
      name: t.text,
      ws: t.ws,
      path: `/texts/${t.text}${suffix}`,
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
  const built = { items: out, keys: out.map((c) => searchKey(`${c.name} ${c.description}`)) };
  cache.set(index, built);
  return built;
}

/**
 * What a working copy may link to that matches `query` (a case-insensitive substring of the name or description,
 * compared in NFC on both sides; names are returned as stored), Guide sections first, then texts, then lexicon
 * entries; at most `limit`.
 */
export function linkCandidates(
  index: ProjectIndex,
  project: Project,
  query = "",
  limit = LINK_LIMIT,
): LinkCandidate[] {
  const q = searchKey(query.trim());
  const out: LinkCandidate[] = [];
  const { items, keys } = allCandidates(index, project);
  for (let i = 0; i < items.length; i++) {
    if (q && !(keys[i] as string).includes(q)) continue;
    out.push(items[i] as LinkCandidate);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * The fwmd link for a candidate, in the canonical form the writer produces (form A, or E without a path). `text`
 * replaces the entry's name as the link text.
 */
export function linkMarkup(c: LinkCandidate, project: Project, text?: string): string {
  const doc: FwmdDocument = {
    frontMatter: null,
    analysis: projectTag(project, project.analysis),
    vernacular: projectTag(project, project.vernacular),
    findings: [],
    blocks: [
      {
        kind: "paragraph",
        runs: [
          {
            // Words the person selected are the link's text (#373); a Guide paragraph's own language is the analysis one.
            text: text ?? c.name,
            ...runLanguage(project, text === undefined ? c.ws : project.analysis),
            props: { s133: "Hyperlink" },
            link: { guid: c.guid },
          },
        ],
      },
    ],
  };
  const withObject: Project = {
    ...project,
    objects: [{ guid: c.guid, name: c.name, ...(c.path && { path: c.path }) }],
  };
  return serialize(doc, { project: withObject, mode: "inline" });
}
