import { basename } from "node:path";
import { emptyWordListsToml, type PanGlossEngine, rootsPath, textPolicyPath } from "@vern/engine";
import { samePath } from "./spell-ignore.ts";

export type WorkspaceInputKind = "word-lists" | "text-policy";

/** Options returned to `watchPangloss` so diff/extraPaths logic stays in one module. */
export interface InputWatchOptions {
  extraPaths?: () => readonly string[];
  differs?: (path: string, text: string | undefined) => boolean;
}

/**
 * Sends to every engine side by side and waits only for those that are not loading, so nothing a person does waits for
 * a grammar to load. An engine still loading is sent too; `late` receives its answer when it settles, with `last` true
 * on the final loading engine. A rejected loading send still decrements the waiting counter (and notifies `onReject`
 * if provided) so no unhandled rejection escapes and `last` accounting stays accurate.
 */
export async function dispatchReady<E extends { engine: PanGlossEngine }, R>(
  engines: readonly E[],
  send: (engine: E) => Promise<R>,
  late: (answer: R, last: boolean) => unknown,
  onReject?: (error: unknown, last: boolean) => unknown,
): Promise<R[]> {
  const loading = engines.filter((e) => e.engine.state.kind === "loading");
  let waiting = loading.length;
  for (const e of loading) {
    let sent: Promise<R>;
    try {
      sent = send(e);
    } catch (error) {
      const last = --waiting === 0;
      onReject?.(error, last);
      continue;
    }
    sent.then(
      (answer) => late(answer, --waiting === 0),
      (error) => {
        const last = --waiting === 0;
        onReject?.(error, last);
      },
    );
  }
  return Promise.all(engines.filter((e) => !loading.includes(e)).map(send));
}

/**
 * Coalesces concurrent runs per key: at most one run executes at a time for a key, and any calls arriving while it
 * runs cause exactly one follow-up pass so an older read is never sent after a newer one (even if an earlier pass throws).
 */
export class SerialCoalescer<R> {
  readonly #running = new Map<string, { again: boolean; done: Promise<R> }>();

  run(key: string, work: () => Promise<R>): Promise<R> {
    const held = this.#running.get(key);
    if (held) {
      held.again = true;
      return held.done;
    }
    const slot = { again: false, done: undefined as unknown as Promise<R> };
    slot.done = (async () => {
      try {
        let settled: { ok: true; value: R } | { ok: false; error: unknown };
        do {
          slot.again = false;
          try {
            settled = { ok: true, value: await work() };
          } catch (error) {
            settled = { ok: false, error };
          }
        } while (slot.again);
        if (!settled.ok) throw settled.error;
        return settled.value;
      } finally {
        this.#running.delete(key);
      }
    })();
    this.#running.set(key, slot);
    return slot.done;
  }
}

/**
 * Once-per-text refusal suppression with recovery-after-fix: a refused document warns once while still held on disk,
 * is forgotten once its file no longer holds it (so fixing and re-introducing warns again), and an undone/replaced
 * document stays quiet only while no file holds it.
 */
export class RefusalDedupe {
  readonly #told = new Map<string, string | undefined>();
  readonly #undone = new Set<string>();

  /** Marks a document as undone/overwritten so stale late refusals for it are suppressed while unheld. */
  markUndone(document: string): void {
    this.#undone.add(document);
  }

  /** Re-arms a document (for instance when Vern writes it again). */
  rearm(document: string): void {
    this.#undone.delete(document);
  }

  /** Drops told documents that `isHeld(document, tag)` says are no longer present in their file on disk. */
  prune(isHeld: (document: string, tag: string | undefined) => boolean): void {
    for (const [document, tag] of this.#told) {
      if (!isHeld(document, tag)) this.#told.delete(document);
    }
  }

  /** True when `document` should be suppressed right now given whether some file currently holds it. */
  isSuppressed(document: string, inForce: boolean): boolean {
    return this.#told.has(document) || (this.#undone.has(document) && !inForce);
  }

  /** Records that `document` has been warned about for `tag`. */
  markTold(document: string, tag: string | undefined): void {
    this.#told.set(document, tag);
  }

  hasTold(document: string): boolean {
    return this.#told.has(document);
  }

  get toldCount(): number {
    return this.#told.size;
  }

  get entries(): IterableIterator<[string, string | undefined]> {
    return this.#told.entries();
  }

  clear(): void {
    this.#told.clear();
    this.#undone.clear();
  }
}

interface SentRecord {
  /** Original key (unnormalized path for `extraPaths`, or logical key for text-policy). */
  rawKey: string;
  value: string;
  project?: string | undefined;
}

interface DocPathRecord {
  path: string;
  projects: Set<string>;
}

const UNSCOPED = "";

export interface WorkspaceInputsCollaborators {
  rootsCache?: { forget(project: string): void } | undefined;
  listRefusals?: { forget(project: string): void } | undefined;
  lexiconNotices?: { forget(project: string): void } | undefined;
}

/**
 * Unified, vscode-free coordination module for `.pangloss/*` workspace inputs (`word-lists.*.toml`,
 * `text-policy.*.toml`, and watcher options for `roots.*.json`):
 * - Tracks `lastSent` snapshots per `(kind, key)` and clears on ENOENT (`undefined`) or `clearProject(project)`.
 * - Maps word-list document text back to its file path scoped per project, so reloading Project A never wipes
 *   Project B's in-flight refusal/taken lookup.
 * - Dispatches pushes to ready engines without waiting for loading ones (`dispatchReady`).
 * - Builds `watchPangloss` `{ extraPaths, differs }` options for all three file kinds from one seam.
 * - Forwards `clearProject(project)` to attached `rootsCache`, `listRefusals`, and `lexiconNotices` collaborators.
 */
export class WorkspaceInputs {
  readonly #sent: Record<WorkspaceInputKind, Map<string, SentRecord>> = {
    "word-lists": new Map(),
    "text-policy": new Map(),
  };
  /**
   * Reverse index for word-lists read during serve start, scoped by project set so one project reloading or seeing
   * ENOENT never drops another project's in-flight refusal/taken callback.
   */
  readonly #listPathsByDoc = new Map<string, DocPathRecord>();
  readonly #getCollaborators: () => WorkspaceInputsCollaborators;

  constructor(
    collaborators: WorkspaceInputsCollaborators | (() => WorkspaceInputsCollaborators) = {},
  ) {
    this.#getCollaborators =
      typeof collaborators === "function" ? collaborators : () => collaborators;
  }

  #norm(kind: WorkspaceInputKind, key: string, isPath?: boolean): string {
    return (isPath ?? kind !== "text-policy") ? samePath(key) : key;
  }

  #detachProjectFromListPath(path: string, project: string): void {
    const target = samePath(path);
    for (const [doc, rec] of this.#listPathsByDoc) {
      if (samePath(rec.path) !== target) continue;
      rec.projects.delete(project);
      if (rec.projects.size === 0) this.#listPathsByDoc.delete(doc);
    }
  }

  /**
   * Records the value last sent or loaded for `(kind, key)`. Passing `undefined` deletes the entry (e.g. on ENOENT),
   * so an unseen file never triggers a spurious delete on a later folder event (#697).
   */
  noteSent(
    kind: WorkspaceInputKind,
    key: string,
    value: string | undefined,
    opts?: { project?: string; isPath?: boolean },
  ): void {
    const id = this.#norm(kind, key, opts?.isPath);
    const map = this.#sent[kind];
    if (value === undefined) {
      map.delete(id);
      return;
    }
    map.set(id, { rawKey: key, value, project: opts?.project });
  }

  /**
   * Records a word-list file read for a send or serve start (or clears it when `document` is undefined on ENOENT).
   * Keeps both the forward `path -> document` diff record and the project-scoped reverse `document -> path` refusal
   * lookup in sync. Passing `project` replaces any older reverse entry that `project` held for `path`.
   */
  noteListSent(path: string, document: string | undefined, project?: string): void {
    this.noteSent("word-lists", path, document, { project, isPath: true });
    if (project !== undefined) {
      this.#detachProjectFromListPath(path, project);
      if (document !== undefined) {
        const held = this.#listPathsByDoc.get(document);
        if (held) {
          held.path = path;
          held.projects.add(project);
        } else {
          this.#listPathsByDoc.set(document, { path, projects: new Set([project]) });
        }
      }
      return;
    }
    if (document === undefined) {
      this.#detachProjectFromListPath(path, UNSCOPED);
      return;
    }
    const held = this.#listPathsByDoc.get(document);
    if (held) {
      held.path = path;
      held.projects.add(UNSCOPED);
    } else {
      this.#listPathsByDoc.set(document, { path, projects: new Set([UNSCOPED]) });
    }
  }

  /**
   * File path previously recorded for a word-list `document` (for serve-start refusal/taken callbacks).
   * When `project` is supplied, matches entries held by `project` or unscoped entries.
   */
  listPathFor(document: string, project?: string): string | undefined {
    const rec = this.#listPathsByDoc.get(document);
    if (!rec) return undefined;
    if (project === undefined || rec.projects.has(project) || rec.projects.has(UNSCOPED)) {
      return rec.path;
    }
    return undefined;
  }

  /** Last recorded value for `(kind, key)`, or undefined when never recorded or cleared. */
  sentValue(kind: WorkspaceInputKind, key: string, isPath?: boolean): string | undefined {
    return this.#sent[kind].get(this.#norm(kind, key, isPath))?.value;
  }

  /** True when a record exists for `(kind, key)` and still equals `value`. */
  isCurrent(kind: WorkspaceInputKind, key: string, value: string, isPath?: boolean): boolean {
    return this.#sent[kind].get(this.#norm(kind, key, isPath))?.value === value;
  }

  /** True when a record exists for `(kind, key)` and differs from `current` (used for folder-swap diffs). */
  differs(
    kind: WorkspaceInputKind,
    key: string,
    current: string | undefined,
    isPath?: boolean,
  ): boolean {
    const held = this.#sent[kind].get(this.#norm(kind, key, isPath));
    return held !== undefined && held.value !== current;
  }

  /** True when any tracked key matching `(kind, key)` exists. */
  has(kind: WorkspaceInputKind, key: string, isPath?: boolean): boolean {
    return this.#sent[kind].has(this.#norm(kind, key, isPath));
  }

  /** Unnormalized keys currently tracked for `kind` (used for `watchPangloss` `extraPaths`). */
  trackedKeys(kind: WorkspaceInputKind): string[] {
    return [...this.#sent[kind].values()].map((r) => r.rawKey);
  }

  /** Drops one file's record (e.g. on delete or ENOENT). */
  forget(kind: WorkspaceInputKind, key: string, isPath?: boolean): void {
    this.#sent[kind].delete(this.#norm(kind, key, isPath));
    if (kind === "word-lists") this.#detachProjectFromListPath(key, UNSCOPED);
  }

  /** Clears all recorded entries for one input kind (and the word-list reverse index when clearing `word-lists`). */
  clearKind(kind: WorkspaceInputKind): void {
    this.#sent[kind].clear();
    if (kind === "word-lists") this.#listPathsByDoc.clear();
  }

  /**
   * Clears all per-project state when a grammar reloads or closes (`clearAnswersOf` / `reloadGrammar`).
   * - Clears forward `word-lists` sent records so a removed/swapped file is never masked by a previous grammar's
   *   snapshot (#697), while removing only `project` from `#listPathsByDoc` so other grammars' in-flight
   *   refusal/taken callbacks are never dropped.
   * - Drops project-scoped `text-policy` records for `project` (and any untagged records), leaving other projects'
   *   swap-back snapshots intact.
   * - Forwards `forget(project)` to any attached `rootsCache`, `listRefusals`, and `lexiconNotices`.
   */
  clearProject(project: string): void {
    this.#sent["word-lists"].clear();
    for (const [doc, rec] of this.#listPathsByDoc) {
      rec.projects.delete(project);
      if (rec.projects.size === 0) this.#listPathsByDoc.delete(doc);
    }
    for (const [key, rec] of this.#sent["text-policy"]) {
      if (rec.project === undefined || rec.project === project) {
        this.#sent["text-policy"].delete(key);
      }
    }
    const collaborators = this.#getCollaborators();
    collaborators.rootsCache?.forget(project);
    collaborators.listRefusals?.forget(project);
    collaborators.lexiconNotices?.forget(project);
  }

  /** Clears every tracked record across all input kinds (used on workspace close). */
  clearAll(): void {
    this.clearKind("word-lists");
    this.clearKind("text-policy");
  }

  /**
   * Dispatches to ready engines concurrently and delivers loading engines' answers to `late(answer, last)` as they
   * finish.
   */
  pushReady<E extends { engine: PanGlossEngine }, R>(
    engines: readonly E[],
    send: (engine: E) => Promise<R>,
    late: (answer: R, last: boolean) => unknown,
    onReject?: (error: unknown, last: boolean) => unknown,
  ): Promise<R[]> {
    return dispatchReady(engines, send, late, onReject);
  }

  /** Builds `watchPangloss` options for `word-lists.*.toml`. */
  wordListsWatchOptions(
    languageOfListFile: (path: string) => string | undefined,
    emptyToml: (tag: string) => string = emptyWordListsToml,
  ): InputWatchOptions {
    return {
      extraPaths: () => this.trackedKeys("word-lists"),
      differs: (path, text) => {
        const tag = languageOfListFile(path);
        if (!tag) return false;
        return this.differs("word-lists", path, text ?? emptyToml(tag), true);
      },
    };
  }

  /** Builds `watchPangloss` options for `text-policy.*.toml`. */
  textPolicyWatchOptions<
    E extends { project: string; vernacular: readonly string[]; defaultTag: string | undefined },
  >(deps: {
    folder(): string | undefined;
    engines(): readonly E[];
    keyOf(tags: readonly string[], defaultTag: string | undefined, project?: string): string;
    snapshotFor(tags: readonly string[], defaultTag: string | undefined): string;
  }): InputWatchOptions {
    return {
      extraPaths: () => {
        const root = deps.folder();
        if (!root) return [];
        return deps.engines().flatMap((e) => e.vernacular.map((tag) => textPolicyPath(root, tag)));
      },
      differs: () =>
        deps.engines().some((e) => {
          const key = deps.keyOf(e.vernacular, e.defaultTag, e.project);
          return this.differs(
            "text-policy",
            key,
            deps.snapshotFor(e.vernacular, e.defaultTag),
            false,
          );
        }),
    };
  }

  /** Builds `watchPangloss` options for `roots.*.json` (diffing stays in `roots-cache.ts` / `engine.sentLexicon()`). */
  rootsWatchOptions(deps: {
    folder(): string | undefined;
    startedProjects(): readonly string[];
    langOf(project: string): string | undefined;
    fileDiffers(folder: string, filePath: string): boolean;
  }): InputWatchOptions {
    return {
      extraPaths: () => {
        const folder = deps.folder();
        if (!folder) return [];
        return deps.startedProjects().flatMap((project) => {
          const lang = deps.langOf(project);
          const p = lang ? rootsPath(folder, lang) : undefined;
          return p?.ok ? [p.value] : [];
        });
      },
      differs: (filePath) => {
        const folder = deps.folder();
        if (!folder) return false;
        if (!/^roots\.(.+)\.json$/.test(basename(filePath))) return false;
        return deps.fileDiffers(folder, filePath);
      },
    };
  }
}
