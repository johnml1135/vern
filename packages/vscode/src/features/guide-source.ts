// The Grammar Guide as the extension sees it: parts and sections read from the project, written as fwmd.
// No `vscode` import, so it is unit-tested directly.
import { createHash } from "node:crypto";
import type { Guide, GuideItem, MultiStr, ProjectIndex, WsInfo } from "@vern/fieldworks";
import {
  type GuideSectionSource,
  guideText,
  type Project,
  type ProjectWritingSystem,
} from "@vern/fwmd";

export function titleOf(name: MultiStr, analysis: string): string {
  return name[analysis] ?? Object.values(name)[0] ?? "";
}

/** The fwmd `Project` of an index: its writing systems with the LDML direction and font. */
export function projectOf(index: ProjectIndex): Project {
  const all = index.ws();
  const analysis = all.find((w) => w.kind === "analysis" && w.isDefault)?.id ?? "en";
  const vernacular = all.find((w) => w.kind === "vern" && w.isDefault)?.id ?? "qaa";
  const writingSystems: Record<string, ProjectWritingSystem> = {};
  for (const w of all) writingSystems[w.id] = wsOf(w);
  return { analysis, vernacular, writingSystems };
}

function wsOf(w: WsInfo): ProjectWritingSystem {
  return {
    lang: w.id.split("-x-")[0] ?? w.id,
    dir: w.rtl ? "rtl" : "ltr",
    font: w.fontFamily ?? "Charis SIL",
  };
}

export interface GuideNode {
  id: string;
  abbreviation: string;
  title: string;
  /** 1 = part, 2 = section (deeper items are shown as sections). */
  level: 1 | 2;
  parentId?: string;
}

export function guideNodes(guide: Guide, analysis: string): GuideNode[] {
  return guide.items.map((it) => ({
    id: it.id,
    abbreviation: it.abbreviation,
    title: titleOf(it.name, analysis),
    level: it.depth === 1 ? 1 : 2,
    ...(it.parentId && { parentId: it.parentId }),
  }));
}

const source = (it: GuideItem, analysis: string): GuideSectionSource => ({
  abbreviation: it.abbreviation,
  title: titleOf(it.name, analysis),
  level: it.depth === 1 ? 1 : 2,
  paragraphs: it.paragraphs.map((p) => ({
    ...(p.style && { style: p.style }),
    ...(p.props && { props: p.props }),
    runs: p.runs,
  })),
});

/** One item (a part's own text, or a section) as a whole fwmd file. */
export function itemText(guide: Guide, id: string, project: Project): string | undefined {
  const it = guide.items.find((i) => i.id === id);
  return it && guideText([source(it, project.analysis)], project);
}

/** A section on its own, under its part's heading: a valid per-part file holding one section. */
export function sectionInPartText(guide: Guide, id: string, project: Project): string | undefined {
  const it = guide.items.find((i) => i.id === id);
  const part = partOf(guide, id);
  if (!it || !part) return undefined;
  if (part.id === it.id) return itemText(guide, id, project);
  return guideText(
    [{ ...source(part, project.analysis), paragraphs: [] }, source(it, project.analysis)],
    project,
  );
}

/** A part with all its sections, in order: the per-part layout of Motif's export. */
export function partText(guide: Guide, partId: string, project: Project): string | undefined {
  const part = guide.items.find((i) => i.id === partId);
  if (!part) return undefined;
  const below = guide.items.filter((i) => descendsFrom(guide, i, partId));
  return guideText(
    [part, ...below].map((i) => source(i, project.analysis)),
    project,
  );
}

function descendsFrom(guide: Guide, it: GuideItem, ancestor: string): boolean {
  for (let p = it.parentId; p; p = guide.items.find((i) => i.id === p)?.parentId) {
    if (p === ancestor) return true;
  }
  return false;
}

/** The top-level part an item belongs to (itself for a part). */
export function partOf(guide: Guide, id: string): GuideItem | undefined {
  let cur = guide.items.find((i) => i.id === id);
  while (cur?.parentId) cur = guide.items.find((i) => i.id === cur?.parentId);
  return cur;
}

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export function slug(s: string): string {
  const out = s
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return out || "guide";
}
