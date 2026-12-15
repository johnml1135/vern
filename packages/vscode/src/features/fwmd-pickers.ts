// What the live editor's pickers ask of the project (#274), vscode-free so a unit test runs it. Read only: the link
// items come from the project index, the analyses from the engine; nothing is written to FieldWorks.
import type { WordAnalysis } from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import type { WsInfo } from "@vern/fieldworks/types";
import type { Project } from "@vern/fwmd";
import type { WireLinkItem, WireSense, WireWordAnalysis } from "@vern/fwmd-live/host";
import { glossTiersOf, headwordsOf, interlinearModels, piecesOf, plainMorph } from "@vern/ui/host";
import { type LinkCandidate, linkCandidates, linkMarkup } from "./guide-link.ts";

/** The most links the picker lists for one query. */
const LIMIT = 50;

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
  text?: string,
): string | undefined {
  const c: LinkCandidate | undefined = linkCandidates(
    index,
    project,
    "",
    Number.POSITIVE_INFINITY,
  ).find((x) => x.guid === guid);
  return c && linkMarkup(c, project, text);
}

/** All the analyses of a word as the interlinear model lays them out, with the tier words each would write. */
export function wireAnalyses(
  a: WordAnalysis,
  ws: readonly WsInfo[],
  index: ProjectIndex | undefined,
): WireWordAnalysis[] {
  const headwords = index ? headwordsOf(a, (id) => index.entry(id), ws) : {};
  const out: WireWordAnalysis[] = [];
  for (const m of interlinearModels(a, ws, headwords)) {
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

/** What a form and a lexicon form are compared on: NFC, case folded, without the `-`/`=` markers at the edges. */
const formKey = (s: string) =>
  s
    .normalize("NFC")
    .toLowerCase()
    .replace(/^[-=\s]+|[-=\s]+$/g, "");

// A memo with a hard cap: one form table per project index (about one pass over its entries to build), at most
// MAX_FORM_TABLES kept, the oldest dropped first. An index is read-only once built, so a table is never stale.
const MAX_FORM_TABLES = 3;
const byForm = new Map<ProjectIndex, Map<string, string[]>>();

/** How many form tables the memo holds (for the cap's test). */
export const formTablesKept = () => byForm.size;

/** Entry ids by every form they have (lexeme form, citation form, allomorphs), built once per index. */
function entriesByForm(index: ProjectIndex): Map<string, string[]> {
  const hit = byForm.get(index);
  if (hit) return hit;
  const out = new Map<string, string[]>();
  for (const id of index.entryIds()) {
    const e = index.entry(id);
    if (!e) continue;
    const forms = new Set<string>();
    for (const ms of [e.lexemeForm, e.citationForm, ...e.allomorphs.map((a) => a.form)])
      for (const f of Object.values(ms ?? {})) if (f) forms.add(formKey(f));
    for (const f of forms) {
      if (f === "") continue;
      const ids = out.get(f);
      if (ids) ids.push(id);
      else out.set(f, [id]);
    }
  }
  byForm.set(index, out);
  while (byForm.size > MAX_FORM_TABLES) {
    const oldest = byForm.keys().next();
    if (oldest.done) break;
    byForm.delete(oldest.value);
  }
  return out;
}

/**
 * The senses of every entry that has `form`, each with the gloss `\ge` would hold for it: one morpheme, no space and
 * no inner joiner (#372). Read only. A sense with no gloss in the analysis language is left out. Senses of one entry
 * that write the same gloss are one row with every part of speech and definition they have (#384): the page would
 * write the same word for each.
 */
export function morphemeSenses(index: ProjectIndex, project: Project, form: string): WireSense[] {
  const ws = index.ws();
  const out: WireSense[] = [];
  for (const id of entriesByForm(index).get(formKey(form)) ?? []) {
    const e = index.entry(id);
    if (!e) continue;
    const entry = piecesOf(e.headword, ws, "vern")[0]?.text ?? form;
    const byGloss = new Map<string, WireSense>();
    for (const s of e.senses) {
      const gloss = plainMorph(piecesOf(s.gloss, ws, "analysis", project.analysis)[0]?.text ?? "");
      if (gloss === "") continue;
      const pos = piecesOf(s.posAbbr, ws, "analysis", project.analysis)[0]?.text;
      const definition = piecesOf(s.definition, ws, "analysis", project.analysis)[0]?.text;
      const row = byGloss.get(gloss);
      if (!row) {
        const made: WireSense = { key: s.id, gloss, entry };
        if (pos) made.pos = [pos];
        if (definition) made.definitions = [definition];
        byGloss.set(gloss, made);
        out.push(made);
        continue;
      }
      if (pos && !row.pos?.includes(pos)) row.pos = [...(row.pos ?? []), pos];
      if (definition && !row.definitions?.includes(definition))
        row.definitions = [...(row.definitions ?? []), definition];
    }
  }
  return out;
}
