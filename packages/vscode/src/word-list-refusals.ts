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
}

export class WordListRefusals {
  readonly #refused = new Map<string, RefusedList & { document: string }>();
  readonly #listeners = new Set<() => void>();
  readonly #show: (message: string, path: string) => void;

  constructor(show: (message: string, path: string) => void) {
    this.#show = show;
  }

  /** `again`: the person just acted on the file, so they are told even when it was already refused. */
  refused(path: string, document: string, reason: string, again = false): void {
    const key = samePath(path);
    const before = this.#refused.get(key);
    this.#refused.set(key, { path, document, reason });
    if (before?.reason !== reason) this.#changed();
    if (before && !again) return;
    this.#show(
      `Vern: PanGloss did not take .pangloss/${basename(path)}, so words in it may be marked until it is corrected: ${reason}`,
      path,
    );
  }

  /** The file is no longer refused: PanGloss took it, or it is gone. */
  taken(path: string): void {
    if (this.#refused.delete(samePath(path))) this.#changed();
  }

  clear(): void {
    if (this.#refused.size === 0) return;
    this.#refused.clear();
    this.#changed();
  }

  /** PanGloss refused exactly this text of the file. */
  holds(path: string, document: string | undefined): boolean {
    return document !== undefined && this.#refused.get(samePath(path))?.document === document;
  }

  /** Every file refused now, with PanGloss's latest reason. */
  list(): RefusedList[] {
    return [...this.#refused.values()].map(({ path, reason }) => ({ path, reason }));
  }

  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  #changed(): void {
    for (const l of this.#listeners) l();
  }
}
