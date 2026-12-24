import { basename, dirname } from "node:path";

/** A project's folder. An unpacked `.fwbackup` is in `backups/<its name>-<hash>` (backup.ts): the hash is not shown. */
const folderOf = (source: string) =>
  dirname(source).replace(/([\\/]backups[\\/][^\\/]+)-[0-9a-f]{12}(?=$|[\\/])/, "$1");

/**
 * The projects' names, those that are equal told apart by their folder: its name, or all of it when those are equal
 * too. `source` is the project's own `.fwdata` path, not the copy Vern reads. With `folderOnly` a whole path is never
 * given (it could hold a person's name), so those are counted.
 */
export function toldApart(
  projects: readonly { name: string; source: string }[],
  folderOnly = false,
): string[] {
  const labels = projects.map(({ name, source }) => {
    const same = projects.filter((p) => p.name === name);
    if (same.length < 2) return name;
    const folder = basename(folderOf(source));
    const shared = same.filter((p) => basename(folderOf(p.source)) === folder).length > 1;
    return `${name} (${shared && !folderOnly ? folderOf(source) : folder})`;
  });
  // Two backups of one file name differ only by their hashes: they are counted instead.
  return labels.map((label, i) =>
    labels.indexOf(label) === labels.lastIndexOf(label)
      ? label
      : `${label} ${labels.slice(0, i + 1).filter((l) => l === label).length}`,
  );
}

/** An open project: its own `.fwdata` path and, once there is one, the copy Vern reads. */
export interface OpenProjectPaths {
  source: string;
  copy?: string;
}

/** What one project is called: on screen, and in text that leaves the window (copied results, the Word Report). */
interface Names {
  shown: string;
  shared: string;
}

/** Looks a project's name up by its copy or its own file. */
export type NameOf = (project: string) => string;

const stemOf = (source: string) => basename(source, ".fwdata");

/**
 * The one place a project gets its name. Those with one name are told apart among the open ones (#606, #677); one
 * that is no longer open keeps the name it had. No key and nothing stored may hold these: they change.
 */
export class ProjectNames {
  readonly #open: () => readonly OpenProjectPaths[];
  /** The own file of each copy met so far. */
  readonly #sources = new Map<string, string>();
  /** The names each project had when it was last open. */
  readonly #kept = new Map<string, Names>();

  constructor(open: () => readonly OpenProjectPaths[]) {
    this.#open = open;
  }

  /** Names among the open projects and `more`, which are shown beside them now. */
  among(more: readonly string[] = [], use: keyof Names = "shown"): NameOf {
    const open = this.#open();
    for (const p of open) if (p.copy !== undefined) this.#sources.set(p.copy, p.source);
    const sourceOf = (path: string) => this.#sources.get(path) ?? path;
    const openSources = new Set(open.map((p) => p.source));
    const named = this.#named(new Set([...openSources, ...more.map(sourceOf)]));
    for (const [source, names] of named)
      if (openSources.has(source) || !this.#kept.has(source)) this.#kept.set(source, names);
    return (path) => {
      const source = sourceOf(path);
      const now = named.get(source);
      if (now) return now[use];
      const kept = this.#kept.get(source);
      // What it had, unless an open project is called that now.
      if (kept && ![...named.values()].some((n) => n[use] === kept[use])) return kept[use];
      return (this.#named(new Set([...named.keys(), source])).get(source) as Names)[use];
    };
  }

  /** On screen. */
  readonly label: NameOf = (project) => this.among()(project);

  /** In copied text and reports. */
  readonly shared: NameOf = (project) => this.among([], "shared")(project);

  /** Where the file's name is shown with its `.fwdata` (load problems). */
  file(source: string, use: keyof Names = "shown"): string {
    return basename(source) + this.among([], use)(source).slice(stemOf(source).length);
  }

  #named(sources: ReadonlySet<string>): Map<string, Names> {
    // By path, so that numbers do not move when another project is made the main one.
    const list = [...sources].sort().map((source) => ({ name: stemOf(source), source }));
    const shown = toldApart(list);
    const shared = toldApart(list, true);
    return new Map(
      list.map((p, i) => [p.source, { shown: shown[i] as string, shared: shared[i] as string }]),
    );
  }
}
