// Spell on the sweep (#455, epic #453): what a block of spell checking is (a line that holds words, with the routing of its
// words in its key), how a slice of them is checked (the controller's `check`), and how the answer reads (outcome and share
// from the counts and flags a block keeps). vscode-free; the editor wiring is in features/spellcheck.ts.
//
// A block is a line. Its key is the routing of its words (project, language, languages, dictionary) and its text: two lines
// with the same key have the same findings, and a change of the declared languages (front matter, a fence) is a different key.
import type { AcceptedCount, RoutedWord } from "@vern/engine";
import type { Doc, DocumentView, OpenDocuments, Span } from "./open-documents.ts";
import { type SpellFinding, shiftFinding } from "./spell-checker.ts";
import {
  type AcceptedShare,
  type SpellController,
  type SpellOutcome,
  type SpellSettings,
  vernacularWords,
} from "./spell-controller.ts";
import { alignToLines, hasMarkup, type LineDoc, touchesMarkup } from "./spell-lines.ts";
import { type Block, type Found, type Sweep, sweep } from "./sweep.ts";

/** A document spell can read: an editor document with lines. */
export type SpellView = DocumentView & LineDoc;

/** A batch of the document (whole lines) is about this many characters; a long document is checked slice by slice. */
export const SLICE_CHARS = 20_000;
/** The most characters of the edited and visible lines sent in the interactive lane (about 500 words); more goes in the background (#437). */
export const INTERACTIVE_CHARS = 4_000;
/** How far past the visible lines still counts as visible: 40 lines of about 100 characters. */
export const MARGIN_CHARS = 4_000;
/** The sweep gives the event loop a turn once it has run this long (ms). */
export const BUDGET_MS = 15;
/** Findings of later slices reach the host at most this often (ms); the first slice and the last always do. */
export const SHOW_EVERY_MS = 750;

const yieldNow = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** The routing of a word: everything about it besides its text that decides how it is checked. */
const routeOf = (w: RoutedWord): string =>
  `${w.project}\u0002${w.lang ?? ""}\u0002${(w.languages ?? []).join(",")}\u0002${w.dictionary ? "d" : ""}`;

export interface SpellSweepDeps<V extends SpellView> {
  controller: SpellController<Doc<V>>;
  settings(): SpellSettings;
  /** The document is one Vern reads as vernacular, spell is on, there is a project, and the scheme is checkable. */
  eligible(doc: Doc<V>): boolean;
  /** The vernacular words of `range` of the document (whole lines), quietly. */
  words(doc: Doc<V>, signal: AbortSignal, range: Span): Promise<RoutedWord[]>;
  /** Findings and counts for the document: through the gate (`doc.publish`). */
  show(found: Found<SpellFinding>, doc: Doc<V>): void;
  clear(doc: Doc<V>): void;
  log(line: string): void;
}

export interface SpellSweep<V extends SpellView> extends Sweep<V, SpellFinding> {
  /** Forgets what the sweep keeps beside the blocks (the markup flag). */
  readonly markup: ReadonlyMap<string, boolean>;
}

/** The blocks of the lines of `range` (whole lines of `text`) that hold words, with their keys, in text order. */
async function blocksOf<V extends SpellView>(
  deps: SpellSweepDeps<V>,
  doc: Doc<V>,
  text: string,
  range: Span,
  signal: AbortSignal,
): Promise<Block[] | undefined> {
  const got = await deps.words(doc, signal, range);
  if (signal.aborted) return undefined;
  const words = vernacularWords(got)
    .filter((w) => w.start >= range[0] && w.start < range[1])
    .sort((a, b) => a.start - b.start);
  const out: Block[] = [];
  let lineEnd = -1;
  let routes: string[] = [];
  let start = 0;
  let end = 0;
  const close = () => {
    if (routes.length === 0) return;
    out.push({ start, end, key: `${routes.join(";")}\u0001${text.slice(start, end)}` });
    routes = [];
  };
  for (const w of words) {
    if (w.start >= lineEnd) {
      close();
      const nl = text.indexOf("\n", w.start);
      lineEnd = nl < 0 ? text.length : nl + 1;
      start = text.lastIndexOf("\n", w.start - 1) + 1;
      end = nl < 0 ? text.length : nl > 0 && text[nl - 1] === "\r" ? nl - 1 : nl;
    }
    const r = routeOf(w);
    if (!routes.includes(r)) routes.push(r);
  }
  close();
  return out;
}

export function spellSweep<V extends SpellView>(
  docs: OpenDocuments<V>,
  deps: SpellSweepDeps<V>,
): SpellSweep<V> {
  /** Per document: some line holds language markup, so a deletion may have removed some (decided at each whole read). */
  const markup = new Map<string, boolean>();
  docs.onClose((doc) => void markup.delete(doc.key));

  const read = async (
    doc: Doc<V>,
    text: string,
    range: Span,
    signal: AbortSignal,
  ): Promise<Block[] | undefined> => {
    const out: Block[] = [];
    let at = range[0];
    while (at < range[1]) {
      // Whole lines of about `SLICE_CHARS`, each read on its own, so a paste does not go through in one step.
      const to = Math.min(range[1], at + SLICE_CHARS);
      const end = Math.min(range[1], alignToLines(doc.view, [at, to])[1]);
      const next = end > at ? end : to;
      const got = await blocksOf(deps, doc, text, [at, next], signal);
      if (!got) return undefined;
      out.push(...got);
      at = next;
      if (at < range[1]) await yieldNow();
    }
    return out;
  };

  const s = sweep<V, SpellFinding>(docs, {
    name: "spell",
    eligible: (doc) => deps.eligible(doc),
    quietMs: () => deps.settings().debounceMs,
    slice: {
      chars: SLICE_CHARS,
      interactiveChars: INTERACTIVE_CHARS,
      marginChars: MARGIN_CHARS,
      budgetMs: BUDGET_MS,
      showEveryMs: SHOW_EVERY_MS,
    },
    blocks: {
      all: async function* ({ doc, text }, signal) {
        let marked = false;
        for (let at = 0; at < text.length; ) {
          const to = Math.min(text.length, at + SLICE_CHARS);
          const end = Math.min(text.length, alignToLines(doc.view, [at, to])[1]);
          const next = end > at ? end : to;
          if (!marked && hasMarkup(text.slice(at, next))) marked = true;
          const got = await blocksOf(deps, doc, text, [at, next], signal);
          if (!got) return;
          yield got;
          at = next;
          await yieldNow();
          if (signal.aborted) return;
        }
        markup.set(doc.key, marked);
      },
      lines: {
        align: (doc, range) => alignToLines(doc.view, range),
        read: async ({ doc, text, range }, signal) => {
          if (hasMarkup(text.slice(range[0], range[1]))) markup.set(doc.key, true);
          return read(doc, text, range, signal);
        },
        // Spell's rule exactly: an edit that touches markup, or a deletion in a document that has markup.
        reaches: (doc, edit) =>
          touchesMarkup(doc.view, edit) || (markup.get(doc.key) === true && edit.oldLength > 0),
      },
    },
    check: (slice, { doc, signal, lane }) => deps.controller.check(doc, slice, signal, lane),
    move: shiftFinding,
    hold: (f) => [f.start, f.end],
    show: (found, doc) => deps.show(found, doc),
    clear: (doc) => deps.clear(doc),
    log: (line) => deps.log(line),
  });
  docs.onChange((doc) => deps.controller.cancelSuggests(doc.key));
  docs.onClose((doc) => deps.controller.cancelSuggests(doc.key));
  return Object.assign(s, { markup });
}

/** Why a document is or is not being spell checked, from what its blocks said (#225). Undefined before anything was shown. */
export function outcomeOf(found: Found<SpellFinding> | undefined): SpellOutcome | undefined {
  if (!found) return undefined;
  const flags = found.summary.flags;
  if (flags.includes("no-check")) return "no-check";
  if (flags.includes("engine-unavailable")) return "engine-unavailable";
  // A block is a line with words: no block, no words.
  return found.coverage.total === 0 ? "no-words" : "on";
}

/** How far the check of a document has got, in characters, while it is not done; undefined when idle or done. */
export function progressOf(
  found: Found<SpellFinding> | undefined,
): { done: number; total: number } | undefined {
  if (!found || found.coverage.complete) return undefined;
  return { done: found.coverage.done, total: found.coverage.total };
}

/** The accepted words of what was checked (the language share, O30), or undefined when the check answered for none. */
export function shareOf(found: Found<SpellFinding>): AcceptedShare | undefined {
  if (!found.summary.flags.includes("answered")) return undefined;
  const counts: AcceptedCount[] = found.summary.accepted.map((a) => ({ ...a }));
  return { counts, unknown: found.summary.unknown, complete: found.coverage.complete };
}
