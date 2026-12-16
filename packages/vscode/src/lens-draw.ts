import type { LensSpan } from "@vern/engine";
import { inSlices, SLICE_ITEMS } from "./slices.ts";

/** What the drawer needs of a document. */
export interface DrawDoc {
  version: number;
  isClosed: boolean;
}

export interface LensDrawDeps<D extends DrawDoc, E, R> {
  /** The text editors that show `doc`; a document with none is not drawn. */
  editors(doc: D): readonly E[];
  /** The document's identity, so the newest draw of each document is known. */
  keyOf(doc: D): string;
  rangeOf(doc: D, span: LensSpan): R;
  /** The languages with a decoration type: each is set (an empty list clears it) on every draw. */
  languages(): Iterable<string>;
  setLens(editor: E, language: string, ranges: R[]): void;
}

/**
 * The underline lens and the ranges of the vernacular colour, without `vscode`: up to `SLICE_ITEMS` spans are turned
 * into ranges here and now, as they always were; more are made a slice at a time (#442) and set only when all are
 * made. Every draw of a document passes the one before it: an older, slower pass finds itself passed (a ticket),
 * the text changed (its version) or the document closed after a turn of the loop, and gives up without setting anything.
 */
export class LensDrawer<D extends DrawDoc, E, R> {
  readonly #deps: LensDrawDeps<D, E, R>;
  readonly #tickets = new Map<string, number>();

  constructor(deps: LensDrawDeps<D, E, R>) {
    this.#deps = deps;
  }

  /** A new draw of `doc` begins: every pass still running for it is stale from now on. */
  begin(doc: D): number {
    const key = this.#deps.keyOf(doc);
    const ticket = (this.#tickets.get(key) ?? 0) + 1;
    this.#tickets.set(key, ticket);
    return ticket;
  }

  /** The document is gone: its passes stop and its ticket is dropped. */
  forget(doc: D): void {
    this.begin(doc);
    this.#tickets.delete(this.#deps.keyOf(doc));
  }

  /** The lens of `doc` (`spans` of the text at `version`; none clears it), after `begin` gave `ticket`. */
  async lens(doc: D, spans: readonly LensSpan[], version: number, ticket: number): Promise<void> {
    const editors = this.#deps.editors(doc);
    if (editors.length === 0) return;
    if (spans.length <= SLICE_ITEMS) {
      for (const editor of editors)
        for (const language of this.#deps.languages())
          this.#deps.setLens(
            editor,
            language,
            spans.filter((s) => s.language === language).map((s) => this.#deps.rangeOf(doc, s)),
          );
      return;
    }
    const ranges = new Map<string, R[]>();
    const done = await inSlices(
      spans,
      (slice) => {
        for (const s of slice) {
          const held = ranges.get(s.language);
          if (held) held.push(this.#deps.rangeOf(doc, s));
          else ranges.set(s.language, [this.#deps.rangeOf(doc, s)]);
        }
      },
      () => this.#stale(doc, version, ticket),
    );
    if (!done) return;
    for (const editor of this.#deps.editors(doc))
      for (const language of this.#deps.languages())
        this.#deps.setLens(editor, language, ranges.get(language) ?? []);
  }

  /** The ranges of `spans` of the document's current text, to `apply`: at once for a few spans, else after the slices that made them. */
  async rangesOf(doc: D, spans: readonly LensSpan[], apply: (ranges: R[]) => void): Promise<void> {
    if (spans.length <= SLICE_ITEMS) {
      apply(spans.map((s) => this.#deps.rangeOf(doc, s)));
      return;
    }
    const version = doc.version;
    const ticket = this.#tickets.get(this.#deps.keyOf(doc)) ?? 0;
    const made: R[] = [];
    const done = await inSlices(
      spans,
      (slice) => {
        for (const s of slice) made.push(this.#deps.rangeOf(doc, s));
      },
      () => this.#stale(doc, version, ticket),
    );
    if (done) apply(made);
  }

  #stale(doc: D, version: number, ticket: number): boolean {
    return (
      doc.isClosed ||
      doc.version !== version ||
      (this.#tickets.get(this.#deps.keyOf(doc)) ?? 0) !== ticket
    );
  }
}
