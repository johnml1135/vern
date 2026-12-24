/**
 * Cuts a long run of Markdown, one the first pass found no `canCutBefore` point in, at the places FieldWorks Markdown's
 * `findCuts` gives: list items, table rows, indented paragraphs (#616). Where a cut may go is its rule alone. This file
 * only chooses which of them start a block, and after an edit searches again by the four steps of its README ("Cuts
 * inside lists and tables"), so that a keystroke parses the text near it and not the whole run.
 */
import {
  type Cut,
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
 * Characters whose insertion or deletion anywhere on a line could affect a Markdown or FWMD block rule
 * (line breaks, NUL, tabs/non-space whitespace, escapes, HTML/quote/div/attr/fence/table/list/heading/link-ref syntax).
 * Plain prose edits (letters, digits, ASCII space, commas, semicolons, periods) pass once past the line's leading prefix.
 */
const UNSAFE_EDIT = /[\r\n\0\t]|[^\S ]|[\\<>{}[\]()"`'~:=+\-*_#|?!/^]/;

/** Characters that may not begin a line's content (after container markers) for a safe skip. */
const UNSAFE_START = /[\s>`~#\-+*_=:{}[\]<|\\"'().!?]/;

/**
 * Sequences on the edited line (from `cs` to line end, checked on both old and new text) that disqualify the fast skip:
 * `|` (table header/body cell counts), HTML block closers (`</`, `-->`, `?>`, `]]>`), and `]:` (link reference
 * definition closure). Checking both old and new catches edits that delete a space or letter to assemble them.
 */
const UNSAFE_LINE = /\||<\/|-->|\?>|\]\]>|]:/;

/** CommonMark caps link reference labels at 999 code points (`rawLabel.length > 1998` aborts in `reference.mjs`). */
const MAX_REF_LABEL_SCAN = 2001;

const isSpaceOrTab = (c: number): boolean => c === 32 || c === 9;
const isDigit = (c: number): boolean => c >= 48 && c <= 57;
const isLineBreak = (c: number): boolean => c === 10 || c === 13;

/** Offset of the first non-space/non-tab character in `[lineStart, lineEnd)`, matching `state.isEmpty` / `tShift`. */
function firstNonSpaceOf(text: string, lineStart: number, lineEnd: number): number {
  let i = lineStart;
  while (i < lineEnd && isSpaceOrTab(text.charCodeAt(i))) i++;
  return i;
}

/**
 * Offset of a line's content after leading spaces, tabs, `>` blockquote markers, and list markers (`- `, `+ `, `* `,
 * `1. `, `1) `). Returns `lineEnd` for a blank or marker-only line.
 */
function contentStartOf(text: string, lineStart: number, lineEnd: number): number {
  let i = lineStart;
  for (;;) {
    while (i < lineEnd && isSpaceOrTab(text.charCodeAt(i))) i++;
    if (i >= lineEnd) return lineEnd;
    const c = text.charCodeAt(i);
    if (c === 62 /* > */) {
      i++;
      continue;
    }
    if (c === 45 /* - */ || c === 43 /* + */ || c === 42 /* * */) {
      if (i + 1 < lineEnd && isSpaceOrTab(text.charCodeAt(i + 1))) {
        i += 2;
        continue;
      }
      break;
    }
    if (isDigit(c)) {
      let j = i;
      while (j < lineEnd && j - i < 9 && isDigit(text.charCodeAt(j))) j++;
      if (
        j < lineEnd &&
        (text.charCodeAt(j) === 46 /* . */ || text.charCodeAt(j) === 41) /* ) */ &&
        j + 1 < lineEnd &&
        isSpaceOrTab(text.charCodeAt(j + 1))
      ) {
        i = j + 2;
        continue;
      }
      break;
    }
    break;
  }
  return i;
}

/** Range `[start, end)` of the line immediately before `lineStart`, clamped at `bodyFrom`. */
function lineBefore(
  text: string,
  lineStart: number,
  bodyFrom: number,
): [number, number] | undefined {
  if (lineStart <= bodyFrom) return undefined;
  let end = lineStart - 1;
  if (
    text.charCodeAt(end) === 10 /* \n */ &&
    end > bodyFrom &&
    text.charCodeAt(end - 1) === 13 /* \r */
  )
    end--;
  let start = end;
  while (start > bodyFrom && !isLineBreak(text.charCodeAt(start - 1))) start--;
  return [start, end];
}

/**
 * Sound fast-skip predicate for #662: returns `true` only when replacing `old.text[p .. old.text.length - q)` with
 * `run.text[p .. run.text.length - q)` cannot change any Markdown or FWMD block rule, `DELIMITER_ROW`, or `findCuts`
 * decision. Since `old.cuts` is `[]` (under the same `basis`), `findCuts` on `run.text` is guaranteed to return `[]`.
 */
function cannotIntroduceCuts(old: CutRun, run: RunAt, p: number, q: number): boolean {
  // Keep `headLength` (front-matter skip and leading BOM skip) identical on both texts.
  if (old.start < run.context.bodyStart || run.start < run.context.bodyStart) return false;
  if ((old.start === 0 || run.start === 0) && (old.start !== run.start || p === 0)) return false;
  // Match `headLength`: markdown-it strips one leading BOM at offset 0 before parsing line 0.
  const bodyFrom = old.start === 0 && old.text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const oldTo = old.text.length - q;
  const newTo = run.text.length - q;
  if (UNSAFE_EDIT.test(old.text.slice(p, oldTo)) || UNSAFE_EDIT.test(run.text.slice(p, newTo)))
    return false;

  // With no line breaks in either changed slice, all edits lie on one line and all other lines are identical.
  let lineStart = p;
  while (lineStart > bodyFrom && !isLineBreak(old.text.charCodeAt(lineStart - 1))) lineStart--;
  let oldLineEnd = oldTo;
  while (oldLineEnd < old.text.length && !isLineBreak(old.text.charCodeAt(oldLineEnd)))
    oldLineEnd++;

  // Do not edit directly after a backslash escape.
  if (p > lineStart && old.text.charCodeAt(p - 1) === 92 /* \ */) return false;

  // The leading indent, container markers, and first content character must stay untouched and rule out block openers.
  const cs = contentStartOf(old.text, lineStart, oldLineEnd);
  if (cs >= oldLineEnd || p <= cs) return false;
  const lead = old.text.charAt(cs);
  if (UNSAFE_START.test(lead)) return false;
  if (isDigit(lead.charCodeAt(0))) {
    // Protect leading digits and the character immediately after them from becoming an ordered list marker.
    let k = cs;
    while (k < oldLineEnd && isDigit(old.text.charCodeAt(k))) k++;
    if (k >= oldLineEnd || p <= k) return false;
    const after = old.text.charCodeAt(k);
    if (after === 46 /* . */ || after === 41 /* ) */) return false;
  }

  // Check both old and new line content so edits cannot alter table `|` cell counts or assemble/break HTML closers
  // (`</`, `-->`, `?>`, `]]>`) or link reference closures (`]:`) by deleting an intervening space or letter.
  const newLineEnd = oldLineEnd + (run.text.length - old.text.length);
  if (
    UNSAFE_LINE.test(old.text.slice(cs, oldLineEnd)) ||
    UNSAFE_LINE.test(run.text.slice(cs, newLineEnd))
  )
    return false;

  // A closing quote or `)` before the edit could end a multi-line link reference title, letting trailing whitespace
  // become non-whitespace (or vice versa) and roll back the reference definition.
  for (let i = cs; i < p; i++) {
    const ch = old.text.charCodeAt(i);
    if (ch === 34 /* " */ || ch === 39 /* ' */ || ch === 41 /* ) */) return false;
  }

  // A preceding line with `]:` can make this line the destination of a link reference definition.
  let prev = lineBefore(old.text, lineStart, bodyFrom);
  if (prev !== undefined) {
    const close = old.text.indexOf("]:", prev[0]);
    if (close >= 0 && close < prev[1]) return false;
  }

  // An earlier line starting with `[` and no unescaped `]` within CommonMark's label limit may still be an open
  // multi-line link reference label whose length or non-blankness this line decides. Stop only on whitespace-only
  // lines (`state.isEmpty`), because 4+-space marker-only lines (`    - `, `    >`) are lazy continuations in
  // `reference.mjs`, and count characters from `firstNonSpaceOf` (`tShift`) to match `rawLabel.length`.
  let labelChars = 0;
  while (prev !== undefined && labelChars <= MAX_REF_LABEL_SCAN) {
    const [ps, pe] = prev;
    const fns = firstNonSpaceOf(old.text, ps, pe);
    if (fns >= pe) break;
    let pcs = contentStartOf(old.text, ps, pe);
    // Skip leading `[^fn]:` footnote markers so their `]` does not hide an unclosed `[` later on the same line.
    while (
      pcs + 1 < pe &&
      old.text.charCodeAt(pcs) === 91 /* [ */ &&
      old.text.charCodeAt(pcs + 1) === 94 /* ^ */
    ) {
      const noteClose = old.text.indexOf("]:", pcs + 2);
      if (noteClose < 0 || noteClose >= pe || old.text.indexOf("]", pcs + 2) !== noteClose) break;
      pcs = contentStartOf(old.text, noteClose + 2, pe);
    }
    if (pcs < pe && old.text.charCodeAt(pcs) === 91 /* [ */) {
      const rb = old.text.indexOf("]", pcs + 1);
      const esc = old.text.indexOf("\\]", pcs + 1);
      if (rb < 0 || rb >= pe || (esc >= 0 && esc < pe)) return false;
    }
    labelChars += pe - fns + 1;
    prev = lineBefore(old.text, ps, bodyFrom);
  }

  return true;
}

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
  if (old === undefined || old.basis !== basis) {
    yield;
    if (signal?.aborted) return undefined;
    return search(run, first, run.text.length) ?? [];
  }
  if (old.text === run.text) return old.cuts;
  const [p, q] = same(old.text, run.text);
  if (old.cuts.length === 0 && cannotIntroduceCuts(old, run, p, q)) return [];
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
