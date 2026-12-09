import { basename, dirname } from "node:path";
import type { SelectionItem, SelectionState } from "@vern/ui/host";

/** What the list needs of a project: its display name and index (the open project when none is named). */
export type GrammarLookup = (
  project?: string,
) => { name: string; index: { ws(): SelectionProjectWs } } | undefined;
type SelectionProjectWs = NonNullable<SelectionState["projects"]>[string]["ws"];

/**
 * The selection with each project's name and writing systems, so the list labels and draws every
 * item as its own project's word. An item naming the open project is the same as one naming none.
 * A project that is no longer open is marked `closed` (the list never draws it as another's word).
 * Two projects with one name get their folder added. The input is not changed.
 */
export function withProjects(
  sel: SelectionState,
  grammar: GrammarLookup,
  openProject?: string,
): SelectionState {
  const projects: NonNullable<SelectionState["projects"]> = {};
  const paths = new Map<string, string>();
  const items: SelectionItem[] = sel.items.map((it) => {
    if (!it.project || it.project !== openProject) return it;
    const { project: _p, ...rest } = it;
    return rest;
  });
  for (const it of items) {
    const key = it.project ?? "";
    if (projects[key]) continue;
    const g = grammar(it.project);
    if (g) projects[key] = { name: g.name, ws: g.index.ws() };
    else if (it.project)
      projects[key] = {
        name: basename(it.project).replace(/\.fwdata$/i, ""),
        ws: [],
        closed: true,
      };
    else continue;
    paths.set(key, it.project ?? openProject ?? "");
  }
  const byName = new Map<string, string[]>();
  for (const [key, p] of Object.entries(projects)) {
    if (!p.closed) byName.set(p.name, [...(byName.get(p.name) ?? []), key]);
  }
  for (const keys of byName.values()) {
    if (keys.length < 2) continue;
    for (const key of keys) {
      const p = projects[key];
      const path = paths.get(key);
      if (p && path) p.name = `${p.name} (${basename(dirname(path))})`;
    }
  }
  return { ...sel, items, projects };
}
