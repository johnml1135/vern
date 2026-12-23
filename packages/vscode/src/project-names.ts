import { basename, dirname } from "node:path";

/**
 * The projects' names, those that are equal told apart by their folder: its name, or all of it when those are equal
 * too. `source` is the project's own `.fwdata` path, not the copy Vern reads.
 */
export function toldApart(projects: readonly { name: string; source: string }[]): string[] {
  return projects.map(({ name, source }) => {
    const same = projects.filter((p) => p.name === name);
    if (same.length < 2) return name;
    const folder = basename(dirname(source));
    const shared = same.filter((p) => basename(dirname(p.source)) === folder).length > 1;
    return `${name} (${shared ? dirname(source) : folder})`;
  });
}
