import { basename } from "node:path";
import {
  emptyDocument,
  type LexiconDocument,
  lexiconContent,
  readRoots,
  rootsPath,
} from "@vern/engine";
import { samePath } from "./spell-ignore.ts";

const NOTHING_LEXICON = lexiconContent(emptyDocument("", "", null));

export interface CachedRoots {
  doc: LexiconDocument | undefined;
  path: string;
}

export interface RootsCacheDeps {
  folder(): string | undefined;
  langOf(project: string): string | undefined;
  /** Test seam; defaults to `readRoots`. */
  read?: typeof readRoots;
}

interface Entry {
  folder: string;
  lang: string;
  path: string;
  value: CachedRoots | undefined;
}

/**
 * Per-project memo of the workspace's parsed Added-stems document so repeated Analysis panel refreshes
 * do not read, parse and schema-validate `roots.<lang>.json` from disk every time (#718).
 */
export class RootsCache {
  readonly #deps: RootsCacheDeps;
  readonly #entries = new Map<string, Entry>();

  constructor(deps: RootsCacheDeps) {
    this.#deps = deps;
  }

  /** The project's roots file and parsed document (`doc` is undefined when unreadable), or undefined when absent. */
  get(project: string): CachedRoots | undefined {
    const folder = this.#deps.folder();
    const lang = this.#deps.langOf(project);
    if (!folder || !lang) {
      this.#entries.delete(project);
      return undefined;
    }
    const p = rootsPath(folder, lang);
    if (!p.ok) {
      this.#entries.delete(project);
      return undefined;
    }
    const known = this.#entries.get(project);
    if (
      known &&
      samePath(known.folder) === samePath(folder) &&
      known.lang === lang &&
      samePath(known.path) === samePath(p.value)
    ) {
      return known.value;
    }
    const read = (this.#deps.read ?? readRoots)(folder, lang);
    // Missing file gives no entry; an unreadable file keeps its path with doc undefined so the card says so.
    const value: CachedRoots | undefined =
      read.ok && read.value === undefined
        ? undefined
        : { doc: read.ok ? read.value : undefined, path: p.value };
    this.#entries.set(project, { folder, lang, path: p.value, value });
    return value;
  }

  /** Drops one project's memo (reload/close in `ProjectRegistry.invalidate`, and when PanGloss takes its lexicon). */
  forget(project: string): void {
    this.#entries.delete(project);
  }

  /** Drops every memo whose roots file is `filePath` (when that file changes on disk). */
  invalidateFile(filePath: string): void {
    const target = samePath(filePath);
    for (const [project, entry] of this.#entries) {
      if (samePath(entry.path) === target) this.#entries.delete(project);
    }
  }

  /** Drops all memos (`rootsTaken` and workspace folder changes). */
  invalidate(): void {
    this.#entries.clear();
  }
}

/** Projects in `catalog` whose default vernacular roots file in `folder` is `filePath`. */
export function projectsWithRootsFile(
  catalog: readonly { project: string }[],
  folder: string,
  langOf: (project: string) => string | undefined,
  filePath: string,
): string[] {
  const target = samePath(filePath);
  return catalog
    .map((c) => c.project)
    .filter((project) => {
      const lang = langOf(project);
      const p = lang ? rootsPath(folder, lang) : undefined;
      return p?.ok === true && samePath(p.value) === target;
    });
}

export interface RootsOnDiskDeps<E extends { project: string }> {
  folder(): string | undefined;
  filePath: string;
  tellUnreadable(filePath: string): void;
  rootsCache: { invalidateFile(filePath: string): void };
  catalog(): readonly { project: string }[];
  startedEngines(catalog: readonly { project: string }[]): readonly E[];
  langOf(project: string): string | undefined;
  read?: typeof readRoots;
  analysis:
    | { rootsChanged(projects: readonly string[], opts?: { reanalyze?: boolean }): void }
    | undefined;
  recheckWords(): void;
  sendRoots(up: readonly E[]): Promise<boolean>;
  rootsTaken(): Promise<void>;
  log(line: string): void;
}

/**
 * True when any running project affected by `filePath` may hold different roots than what is on disk now (or the file
 * cannot be read). Used by `watchPangloss` on folder events so a missed event followed by a grammar loading the newer
 * file does not suppress a swap back (#697).
 */
export function rootsFileDiffers<
  E extends { project: string; engine: { sentLexicon?(): { content: string } | undefined } },
>(opts: {
  folder: string;
  filePath: string;
  catalog: readonly { project: string }[];
  startedEngines: readonly E[];
  langOf(project: string): string | undefined;
  read?: typeof readRoots;
}): boolean {
  const lang = /^roots\.(.+)\.json$/.exec(basename(opts.filePath))?.[1];
  if (!lang) return false;
  const affected = new Set(
    projectsWithRootsFile(opts.catalog, opts.folder, opts.langOf, opts.filePath),
  );
  const up = opts.startedEngines.filter((e) => affected.has(e.project));
  if (up.length === 0) return false;
  const read = (opts.read ?? readRoots)(opts.folder, lang);
  if (!read.ok) return true;
  const content = read.value ? lexiconContent(read.value) : NOTHING_LEXICON;
  return up.some((e) => (e.engine.sentLexicon?.()?.content ?? NOTHING_LEXICON) !== content);
}

/**
 * Handles a changed roots file on disk: clears its memo, sends it to running serves, and refreshes any
 * Analysis panel showing an affected project — including when no serve is running (#718).
 */
export function handleRootsOnDisk<E extends { project: string }>(
  deps: RootsOnDiskDeps<E>,
): Promise<void> {
  deps.rootsCache.invalidateFile(deps.filePath);
  deps.tellUnreadable(deps.filePath);
  const folder = deps.folder();
  if (!folder) return Promise.resolve();
  const catalog = deps.catalog();
  const up = deps.startedEngines(catalog);
  const upSet = new Set(up.map((e) => e.project));
  const affected = projectsWithRootsFile(catalog, folder, deps.langOf, deps.filePath);
  const down = affected.filter((p) => !upSet.has(p));
  let downReadable = false;
  if (down.length > 0) {
    const lang = /^roots\.(.+)\.json$/.exec(basename(deps.filePath))?.[1];
    const read = lang ? (deps.read ?? readRoots)(folder, lang) : undefined;
    // A broken file redraws the unreadable card without spawning a serve that cannot take it.
    downReadable = read === undefined || read.ok;
    deps.analysis?.rootsChanged(down, { reanalyze: downReadable });
  }
  // With no serve up, the next one reads the file itself; Words and an open Analysis panel are stale.
  if (up.length === 0) {
    deps.recheckWords();
    return Promise.resolve();
  }
  return deps
    .sendRoots(up)
    .then((taken) => {
      // As after Add Root, via `rootsTaken` (the sole caller of Words recheck for roots changes, #697).
      if (taken) return deps.rootsTaken();
      // A stopped project using this file may still hold stale verdicts in Words while another serve is up (#697).
      if (downReadable) deps.recheckWords();
      // Nothing sent (unreadable file, or a typo fixed back to what PanGloss holds): still redraw cards.
      const runningAffected = affected.filter((p) => upSet.has(p));
      if (runningAffected.length > 0)
        deps.analysis?.rootsChanged(runningAffected, { reanalyze: false });
      return undefined;
    })
    .catch((e) => deps.log(`Vern: could not send changed roots: ${(e as Error).message}`));
}
