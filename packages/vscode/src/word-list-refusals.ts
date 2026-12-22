// A word list PanGloss refuses marks every word in it again, so the person has to see why. Vern shows PanGloss's own
// reason and the file once while the file stays refused: with delayed autosave every pause while typing is a new text.
// The reason shown in the status bar follows each new refusal.

import { basename } from "node:path";
import { samePath } from "./spell-ignore.ts";

/** The codes that are PanGloss refusing the list itself; a crash or a timeout is not the file's fault. */
export const isListRefusal = (code: string): boolean =>
  code === "bad_request" || code === "request_too_large";

export interface RefusedList {
  path: string;
  reason: string;
  /** The grammar that gave `reason`, when the person needs telling which. */
  grammar?: string | undefined;
}

export interface RefusalContext {
  /** The projects open now; one switched away from does not count as having told. */
  open?(): readonly string[];
  /** The grammar's name, when more than one open grammar holds the file's language. */
  grammar?(path: string, project: string): string | undefined;
}

export class WordListRefusals {
  /** File, then project: one grammar taking a list says nothing about another that refused it (#598). */
  readonly #refused = new Map<string, Map<string, RefusedList & { document: string }>>();
  readonly #listeners = new Set<() => void>();
  readonly #show: (message: string, path: string) => void;

  readonly #context: RefusalContext;

  constructor(show: (message: string, path: string) => void, context: RefusalContext = {}) {
    this.#show = show;
    this.#context = context;
  }

  /** `again`: the person just acted on the file, so they are told even when it was already refused. */
  refused(path: string, project: string, document: string, reason: string, again = false): void {
    const open = this.#context.open?.();
    const told = [...(this.#refused.get(samePath(path))?.keys() ?? [])].some(
      (p) => p === project || !open || open.includes(p),
    );
    this.#edit(path, (by) => {
      // Last, so that the newest reason is the one listed.
      by.delete(project);
      by.set(project, { path, document, reason });
    });
    if (told && !again) return;
    const grammar = this.#context.grammar?.(path, project);
    this.#show(
      `Vern: PanGloss did not take .pangloss/${basename(path)}${grammar ? ` for ${grammar}` : ""}, so words in it may be marked until it is corrected: ${reason}`,
      path,
    );
  }

  /** The project's serve took the file. */
  taken(path: string, project: string): void {
    this.#edit(path, (by) => by.delete(project));
  }

  /** The file is gone. */
  gone(path: string): void {
    this.#edit(path, (by) => by.clear());
  }

  /**
   * The file now reads `document` and only `running` serves can be sent it: another's refusal of an older text no
   * longer counts, as it reads the file afresh when it starts.
   */
  settle(path: string, document: string, running: readonly string[]): void {
    this.#edit(path, (by) => {
      for (const [project, r] of by)
        if (r.document !== document && !running.includes(project)) by.delete(project);
    });
  }

  /** The project's serve is gone for good (a reload made a new copy). */
  forget(project: string): void {
    for (const r of this.list()) this.taken(r.path, project);
  }

  clear(): void {
    for (const r of this.list()) this.gone(r.path);
  }

  /** PanGloss refused exactly this text of the file; `project` asks about that grammar alone. */
  holds(path: string, document: string | undefined, project?: string): boolean {
    if (document === undefined) return false;
    return [...(this.#refused.get(samePath(path)) ?? [])].some(
      ([p, r]) => r.document === document && (project === undefined || p === project),
    );
  }

  /**
   * Every file refused now, with PanGloss's latest reason. With `open`, only the refusals of those projects: one of a
   * project switched away from is kept for when it is back, as its serve still holds the older text.
   */
  list(open?: readonly string[]): RefusedList[] {
    return [...this.#refused.values()].flatMap((by) => {
      const last = [...by].filter(([p]) => !open || open.includes(p)).at(-1);
      if (!last) return [];
      const [project, { path, reason }] = last;
      const grammar = this.#context.grammar?.(path, project);
      return [{ path, reason, ...(grammar ? { grammar } : {}) }];
    });
  }

  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  #edit(path: string, change: (by: Map<string, RefusedList & { document: string }>) => void): void {
    const key = samePath(path);
    const before = JSON.stringify(this.list());
    const by = this.#refused.get(key) ?? new Map<string, RefusedList & { document: string }>();
    change(by);
    if (by.size > 0) this.#refused.set(key, by);
    else this.#refused.delete(key);
    if (JSON.stringify(this.list()) !== before) for (const l of this.#listeners) l();
  }
}
