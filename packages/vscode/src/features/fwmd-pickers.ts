// What the live editor's pickers ask of the project (#274), vscode-free so a unit test runs it. Read only: the link
// items come from the project index, the analyses from the engine; nothing is written to FieldWorks.
import type { WordAnalysis } from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import type { WsInfo } from "@vern/fieldworks/types";
import type { Project } from "@vern/fwmd";
import type { WireLinkItem, WireWordAnalysis } from "@vern/fwmd-live/host";
import { glossTiersOf, headwordsOf, interlinearModels } from "@vern/ui/host";
import { type LinkCandidate, linkCandidates, linkMarkup } from "./guide-link.ts";

/** The most links the picker lists for one query. */
const LIMIT = 50;
/** The most analyses the interlinear picker lists; the hover and panel show the rest. */
const MAX_ANALYSES = 8;

export function linkItems(index: ProjectIndex, project: Project, query: string): WireLinkItem[] {
  return linkCandidates(index, project, query, LIMIT).map((c) => ({
    guid: c.guid,
    name: c.name,
    description: c.description,
    kind: c.kind,
  }));
}

/** The canonical link text for one item, written by the same writer the Guide export uses. */
export function linkMarkupOf(
  index: ProjectIndex,
  project: Project,
  guid: string,
): string | undefined {
  const c: LinkCandidate | undefined = linkCandidates(
    index,
    project,
    "",
    Number.POSITIVE_INFINITY,
  ).find((x) => x.guid === guid);
  return c && linkMarkup(c, project);
}

/** The analyses of a word as the interlinear model lays them out, with the tier words each would write. */
export function wireAnalyses(
  a: WordAnalysis,
  ws: readonly WsInfo[],
  index: ProjectIndex | undefined,
): WireWordAnalysis[] {
  const headwords = index ? headwordsOf(a, (id) => index.entry(id), ws) : {};
  const out: WireWordAnalysis[] = [];
  for (const m of interlinearModels(a, ws, headwords).slice(0, MAX_ANALYSES)) {
    const tiers = glossTiersOf(m);
    if (!tiers) continue;
    out.push({
      tab: m.tab,
      guessed: m.guessed,
      rows: m.rows
        .filter((r) => r.key !== "word")
        .map((r) => ({ label: r.label, cells: r.cells.map((c) => c.text) })),
      tiers: { mb: tiers.mb, ge: tiers.ge, ps: tiers.ps },
    });
  }
  return out;
}
