import type { SelectionItem, SelectionState } from "@vern/ui/host";
import type { NameOf } from "./project-names.ts";

/**
 * What the list needs of a project (the open one when none is named): its own `.fwdata` path (not the copy Vern
 * reads) and its index.
 */
export type GrammarLookup = (
  project?: string,
) => { source: string; ws?: SelectionProjectWs; index: { ws(): SelectionProjectWs } } | undefined;
type SelectionProjectWs = NonNullable<SelectionState["projects"]>[string]["ws"];

/**
 * The selection with each project's name and writing systems, so the list labels and draws every
 * item as its own project's word. An item naming the open project is the same as one naming none.
 * A project that is no longer open is marked `closed` (the list never draws it as another's word).
 * `label` names each (`ProjectNames`). The input is not changed.
 */
export function withProjects(
  sel: SelectionState,
  grammar: GrammarLookup,
  label: NameOf,
  openProject?: string,
): SelectionState {
  const projects: NonNullable<SelectionState["projects"]> = {};
  const items: SelectionItem[] = sel.items.map((it) => {
    if (!it.project || it.project !== openProject) return it;
    const { project: _p, ...rest } = it;
    return rest;
  });
  for (const it of items) {
    const key = it.project ?? "";
    if (projects[key]) continue;
    const g = grammar(it.project);
    if (g) projects[key] = { name: label(g.source), ws: g.ws ?? g.index.ws() };
    else if (it.project) projects[key] = { name: label(it.project), ws: [], closed: true };
  }
  return { ...sel, items, projects };
}
