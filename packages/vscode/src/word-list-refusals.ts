// A word list PanGloss refuses marks every word in it again, so the person has to see why. Vern shows PanGloss's own
// reason and the file once while the file stays refused: with delayed autosave every pause while typing is a new text.
// The reason shown in the status bar follows each new refusal.

import { basename } from "node:path";
import { type RefusalLocation, refusalLocation } from "./refusal-location.ts";
import { samePath } from "./spell-ignore.ts";

/** The codes that are PanGloss refusing the list itself; a crash or a timeout is not the file's fault. */
export const isListRefusal = (code: string): boolean =>
  code === "bad_request" || code === "request_too_large";

export interface RefusedList {
  path: string;
  reason: string;
  /** The grammars that gave `reason`, when the person needs telling which. */
  grammar?: string | undefined;
  /** 1-based line number of the refused file (`PanGloss #1586`). */
  line?: number | undefined;
  /** 1-based Unicode scalar column of the refused file (`PanGloss #1586`). */
  column?: number | undefined;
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
  /** Files whose warning waits (`hold`), and whether a refusal has asked for it. */
  readonly #held = new Map<string, { holds: number; due: boolean }>();
  readonly #show: (message: string, path: string, location?: RefusalLocation) => void;

  readonly #context: RefusalContext;

  constructor(
    show: (message: string, path: string, location?: RefusalLocation) => void,
    context: RefusalContext = {},
  ) {
    this.#show = show;
    this.#context = context;
  }

  /** `again`: the person just acted on the file, so they are told even when it was already refused. */
  refused(
    path: string,
    project: string,
    document: string,
    reason: string,
    again = false,
    location?: RefusalLocation,
  ): void {
    const open = this.#context.open?.();
    const told = [...(this.#refused.get(samePath(path))?.keys() ?? [])].some(
      (p) => p === project || !open || open.includes(p),
    );
    const loc = refusalLocation(location);
    this.#edit(path, (by) => {
      by.set(project, {
        path,
        document,
        reason,
        ...(loc
          ? { line: loc.line, ...(loc.column !== undefined ? { column: loc.column } : {}) }
          : {}),
      });
    });
    if (told && !again) return;
    const held = this.#held.get(samePath(path));
    if (held) held.due = true;
    else {
      // Named even before its project is listed as open.
      const listed = this.#context.open?.();
      this.#warn(path, listed && [...listed, project]);
    }
  }

  /**
   * Until the returned call, a warning due for the file waits, so that it can name every grammar that refused it: the
   * answers of several grammars to one text come one at a time.
   */
  hold(path: string): () => void {
    const key = samePath(path);
    const held = this.#held.get(key) ?? { holds: 0, due: false };
    held.holds++;
    this.#held.set(key, held);
    return () => {
      if (--held.holds > 0) return;
      this.#held.delete(key);
      // Only the projects still open: one removed while the warning waited is not named.
      if (held.due) this.#warn(path, this.#context.open?.());
    };
  }

  #warn(path: string, named: readonly string[] | undefined): void {
    const lines = this.list(named).filter((l) => samePath(l.path) === samePath(path));
    const [first, ...rest] = lines;
    if (!first) return;
    const grammars = lines.flatMap((l) => l.grammar ?? []);
    const reason =
      rest.length === 0
        ? first.reason
        : lines.map((l) => (l.grammar ? `${l.grammar}: ${l.reason}` : l.reason)).join("; ");
    const firstLoc = lines.find((l) => l.line !== undefined);
    const location = firstLoc ? refusalLocation(firstLoc) : undefined;
    this.#show(
      `Vern: PanGloss did not take .pangloss/${basename(path)}${grammars.length ? ` for ${grammars.join(" and ")}` : ""}, so words in it may be marked until it is corrected: ${reason}`,
      path,
      location,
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
   * Every file refused now, once for each reason PanGloss gave, with the grammars that gave it. With `open`, only the
   * refusals of those projects: one of a project switched away from is kept for when it is back, as its serve still
   * holds the older text.
   */
  list(open?: readonly string[]): RefusedList[] {
    return [...this.#refused.values()].flatMap((by) => {
      const shown = [...by].filter(([p]) => !open || open.includes(p));
      // In the order the grammars are open, not the order they happened to answer in.
      if (open) shown.sort(([a], [b]) => open.indexOf(a) - open.indexOf(b));
      const reasons = new Map<
        string,
        { path: string; grammars: string[]; line?: number; column?: number }
      >();
      for (const [project, { path, reason, line, column }] of shown) {
        const lineEntry = reasons.get(reason) ?? { path, grammars: [] };
        const grammar = this.#context.grammar?.(path, project);
        if (grammar) lineEntry.grammars.push(grammar);
        if (lineEntry.line === undefined && line !== undefined) {
          lineEntry.line = line;
          if (column !== undefined) lineEntry.column = column;
        }
        reasons.set(reason, lineEntry);
      }
      return [...reasons].map(([reason, { path, grammars, line, column }]) => ({
        path,
        reason,
        ...(grammars.length ? { grammar: grammars.join(" and ") } : {}),
        ...(line !== undefined ? { line } : {}),
        ...(column !== undefined ? { column } : {}),
      }));
    });
  }

  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  #edit(path: string, change: (by: Map<string, RefusedList & { document: string }>) => void): void {
    const key = samePath(path);
    const shown = () => JSON.stringify(this.list(this.#context.open?.()));
    const before = shown();
    const by = this.#refused.get(key) ?? new Map<string, RefusedList & { document: string }>();
    change(by);
    if (by.size > 0) this.#refused.set(key, by);
    else this.#refused.delete(key);
    if (shown() !== before) for (const l of this.#listeners) l();
  }
}
