/**
 * Cuts a long run of Markdown, one the first pass found no `canCutBefore` point in, at the places FieldWorks Markdown's
 * `findCuts` gives: list items, table rows, indented paragraphs (#616). Where a cut may go is its rule alone. This file
 * only chooses which of them start a block, and after an edit searches again by the four steps of its README ("Cuts
 * inside lists and tables"), so that a keystroke parses the text near it and not the whole run.
 */
import {
  type Cut,
  canSkipFindCuts,
  type DivStack,
  type DocContext,
  findCuts,
} from "../../vendor/markdown-it-fwmd/runs.js";
import { lineHash, pickCut } from "./scan-util.ts";

/** A run that was cut, kept in the outline for the next scan. */
export interface CutRun {
  /** Where the run starts in its file. */
  readonly start: number;
  readonly text: string;
  /** What the cuts depend on beside the text: the front matter and the divs open at the start. */
  readonly basis: string;
  /** Every cut `findCuts` gives, not only those that start a block; offsets and lines count from the run's start. */
  readonly cuts: readonly Cut[];
}

/** The text of one run and what `findCuts` needs to know about its start. */
export interface RunAt {
  readonly start: number;
  readonly text: string;
  readonly context: DocContext;
  readonly divs: DivStack;
}

const LINE_END = /\r\n?|\n/g;

/** The line of the text's end, the first line being 1. */
function lineOfEnd(text: string): number {
  let n = 1;
  for (const _ of text.matchAll(LINE_END)) n++;
  return n;
}

const key = (c: Cut): string => JSON.stringify([c.offset, c.line, c.divs, c.inside]);

/** `findCuts` on the run's text from cut `from` to `end`, offsets and lines counted from the run's start. */
function search(run: RunAt, from: Cut, end: number): Cut[] | null {
  const found = findCuts(run.text.slice(from.offset, end), {
    context: run.context,
    offset: run.start + from.offset,
    line: from.line,
    divs: from.divs,
    ...(from.inside ? { inside: from.inside } : {}),
  });
  return found?.map((c) => ({ ...c, offset: c.offset - run.start })) ?? null;
}

/** How many of the two texts' characters are the same at the start, and at the end of what is left. */
const same = (a: string, b: string): [number, number] => {
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let q = 0;
  while (q < max - p && a.charCodeAt(a.length - 1 - q) === b.charCodeAt(b.length - 1 - q)) q++;
  return [p, q];
};

/**
 * The cuts of `run`, searching again only around what differs from `old`. Yields between searches; `undefined` when
 * `signal` aborted. A fresh search is one `findCuts` of the whole run, a single step.
 */
export function* runCuts(
  run: RunAt,
  basis: string,
  old: CutRun | undefined,
  signal: AbortSignal | undefined,
): Generator<void, readonly Cut[] | undefined> {
  const first: Cut = { offset: 0, line: 1, divs: run.divs };
  if (
    old === undefined ||
    old.basis !== basis ||
    (old.start === 0) !== (run.start === 0) ||
    old.start < run.context.bodyStart ||
    run.start < run.context.bodyStart
  ) {
    yield;
    if (signal?.aborted) return undefined;
    return search(run, first, run.text.length) ?? [];
  }
  if (old.text === run.text) return old.cuts;
  if (
    old.cuts.length === 0 &&
    old.start === run.start &&
    canSkipFindCuts(old.text, run.text, { offset: run.start, bodyStart: run.context.bodyStart })
  )
    return [];
  const [p, q] = same(old.text, run.text);
  const changed = lineOfEnd(run.text.slice(0, p));
  const oldEnd = lineOfEnd(old.text.slice(0, old.text.length - q));
  const lines = lineOfEnd(run.text.slice(0, run.text.length - q)) - oldEnd;
  const chars = run.text.length - old.text.length;
  const before = [first, ...old.cuts.filter((c) => c.line <= changed - 2)];
  const tail = old.cuts
    .filter((c) => c.line >= oldEnd + 2)
    .map((c) => ({ ...c, offset: c.offset + chars, line: c.line + lines }));
  const at = new Map(tail.map((c, i) => [key(c), i]));
  let from = before.length - 1;
  // Text to a little past the old cuts below the change, and more of it each time none of them comes back.
  for (let reach = 2; ; ) {
    yield;
    if (signal?.aborted) return undefined;
    const end = tail[reach]?.offset;
    const found = search(run, before[from] as Cut, end ?? run.text.length);
    if (found === null) {
      // The cut no longer holds: back to the last one before it that is inside no list or table.
      do from--;
      while (from > 0 && (before[from] as Cut).inside !== undefined);
      if (from < 0) return [];
      continue;
    }
    const kept = before.slice(1, from + 1);
    const i = found.findIndex((c) => at.has(key(c)));
    if (i >= 0)
      return [...kept, ...found.slice(0, i), ...tail.slice(at.get(key(found[i] as Cut)) as number)];
    if (end === undefined) return [...kept, ...found];
    reach *= 4;
  }
}

/**
 * The cuts that start a block: the choice plain text's paragraphs have (`pickCut`), by the line's own hash, so that what
 * is typed changes the block it is in and, rarely, the next.
 */
export function* blockCuts(text: string, cuts: readonly Cut[]): Generator<void, Cut[]> {
  const picked: Cut[] = [];
  let last = 0;
  let seen = 0;
  for (const cut of cuts) {
    let end = cut.offset;
    while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end++;
    if (pickCut(cut.offset - last, lineHash(text, cut.offset, end))) {
      picked.push(cut);
      last = cut.offset;
    }
    if (++seen % 512 === 0) yield;
  }
  return picked;
}
