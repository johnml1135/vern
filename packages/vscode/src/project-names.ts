import { basename, dirname } from "node:path";

/** A project's folder. An unpacked `.fwbackup` is in `backups/<its name>-<hash>` (backup.ts): the hash is not shown. */
const folderOf = (source: string) =>
  dirname(source).replace(/([\\/]backups[\\/][^\\/]+)-[0-9a-f]{12}(?=$|[\\/])/, "$1");

/**
 * The projects' names, those that are equal told apart by their folder: its name, or all of it when those are equal
 * too. `source` is the project's own `.fwdata` path, not the copy Vern reads.
 */
export function toldApart(projects: readonly { name: string; source: string }[]): string[] {
  const labels = projects.map(({ name, source }) => {
    const same = projects.filter((p) => p.name === name);
    if (same.length < 2) return name;
    const folder = basename(folderOf(source));
    const shared = same.filter((p) => basename(folderOf(p.source)) === folder).length > 1;
    return `${name} (${shared ? folderOf(source) : folder})`;
  });
  // Two backups of one file name differ only by their hashes: they are counted instead.
  return labels.map((label, i) =>
    labels.indexOf(label) === labels.lastIndexOf(label)
      ? label
      : `${label} ${labels.slice(0, i + 1).filter((l) => l === label).length}`,
  );
}
