// A word list PanGloss refuses marks every word in it again, so the person has to see why. Vern shows PanGloss's own
// reason and the file, once for each text of the file: the same refusal comes again from every engine start.

import { basename } from "node:path";
import { samePath } from "./spell-ignore.ts";

/** The codes that are PanGloss refusing the list itself; a crash or a timeout is not the file's fault. */
export const isListRefusal = (code: string): boolean =>
  code === "bad_request" || code === "request_too_large";

export class WordListRefusals {
  readonly #refused = new Map<string, string>();
  readonly #show: (message: string, path: string) => void;

  constructor(show: (message: string, path: string) => void) {
    this.#show = show;
  }

  /** `again`: the person just acted on the file, so they are told even when this text was already refused. */
  refused(path: string, document: string, reason: string, again = false): void {
    const key = samePath(path);
    if (!again && this.#refused.get(key) === document) return;
    this.#refused.set(key, document);
    this.#show(
      `Vern: PanGloss did not take .pangloss/${basename(path)}, so words in it may be marked until it is corrected: ${reason}`,
      path,
    );
  }

  taken(path: string): void {
    this.#refused.delete(samePath(path));
  }

  /** PanGloss refused exactly this text of the file. */
  holds(path: string, document: string | undefined): boolean {
    return document !== undefined && this.#refused.get(samePath(path)) === document;
  }
}
