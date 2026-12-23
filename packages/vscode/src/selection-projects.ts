import { basename } from "node:path";
import type { SelectionItem, SelectionState } from "@vern/ui/host";
import { toldApart } from "./project-names.ts";

/**
 * What the list needs of a project (the open one when none is named): its display name, its own `.fwdata` path (not
 * the copy Vern reads) and its index.
 */
export type GrammarLookup = (
  project?: string,
) => { name: string; source: string; index: { ws(): SelectionProjectWs } } | undefined;
type SelectionProjectWs = NonNullable<SelectionState["projects"]>[string]["ws"];

/**
 * The selection with each project's name and writing systems, so the list labels and draws every
 * item as its own project's word. An item naming the open project is the same as one naming none.
 * A project that is no longer open is marked `closed` (the list never draws it as another's word).
 * Two projects with one name are told apart by their folders (`toldApart`). The input is not changed.
 */
export function withProjects(
  sel: SelectionState,
  grammar: GrammarLookup,
  openProject?: string,
): SelectionState {
  const projects: NonNullable<SelectionState["projects"]> = {};
  const open: { key: string; name: string; source: string }[] = [];
  const items: SelectionItem[] = sel.items.map((it) => {
    if (!it.project || it.project !== openProject) return it;
    const { project: _p, ...rest } = it;
    return rest;
  });
  for (const it of items) {
    const key = it.project ?? "";
    if (projects[key]) continue;
    const g = grammar(it.project);
    if (g) {
      projects[key] = { name: g.name, ws: g.index.ws() };
      open.push({ key, name: g.name, source: g.source });
    } else if (it.project)
      projects[key] = {
        name: basename(it.project).replace(/\.fwdata$/i, ""),
        ws: [],
        closed: true,
      };
  }
  const names = toldApart(open);
  for (const [i, { key }] of open.entries()) {
    const p = projects[key];
    if (p) p.name = names[i] as string;
  }
  return { ...sel, items, projects };
}
