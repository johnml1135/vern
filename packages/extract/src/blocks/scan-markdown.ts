import MarkdownIt from "markdown-it";
import { fwmdFrontMatter } from "../fwmd-file.ts";
import { eachLine, isBlank, lineHash, pickCut } from "./scan-util.ts";
import { lineRanges, type TextSource } from "./source.ts";
import { type BlockShape, LIMITS, type Oversize } from "./types.ts";

/**
 * Only markdown-it's block step is used: it says where each top-level block starts and which link reference
 * definitions exist. The inline step, linkify and typography are off (none of it is read), so a step costs a parse of
 * block structure alone.
 */
const md = new MarkdownIt("commonmark").enable("table");
md.core.ruler.disable(["inline", "text_join", "linkify", "replacements", "smartquotes"], true);

/** What the first pass over a Markdown or fwmd text found: where blocks start, and what is known about them. */
export interface MarkdownCuts {
  /** Offsets where a block starts, ascending, the first 0. A block runs to the next one (the last to the end). */
  readonly starts: readonly number[];
  /** Blocks (by start offset) that are one line over `longLineChars`. */
  readonly oversize: ReadonlyMap<number, Oversize>;
  /** Blocks (by start offset) that are a fence or an HTML block, found by scanning lines. */
  readonly shapes: ReadonlyMap<number, BlockShape>;
  /** The normalised labels of every link reference definition markdown-it found. */
  readonly references: ReadonlySet<string>;
  readonly frontMatterEnd: number;
  readonly vernacular?: string | undefined;
  readonly analysis?: string | undefined;
}

/** The key a link reference label has in markdown-it's `references`: what a definition and its uses must agree on. */
export function normalizeLabel(label: string): string {
  return md.utils.normalizeReference(label);
}

interface Top {
  line: number;
  type: string;
}

const LIST_ITEM = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/;
const QUOTE = /^ {0,3}>/;
/** A paragraph line that can start a piece: one that no other block starts with. */
const PROSE_LINE = /^(?:[\p{L}|]|\d+(?![\d.)]))/u;

/** Which lines of a block of this markdown-it type a cut may fall before (the block is then read as two). */
function cutLine(type: string): (line: string) => boolean {
  switch (type) {
    case "bullet_list_open":
    case "ordered_list_open":
      return (l) => LIST_ITEM.test(l);
    case "blockquote_open":
      return (l) => QUOTE.test(l);
    case "paragraph_open":
      return (l) => PROSE_LINE.test(l);
    default:
      return (l) => !isBlank(l);
  }
}

/** The most front matter text kept to read languages from; a longer one is read as far as this and closed there. */
const FRONT_MATTER_TEXT_CHARS = 256 * 1024;

/**
 * The line after the front matter, or 0 when the text has none; and, when `keepText` (fwmd), its text for the languages.
 * The text is kept only up to `FRONT_MATTER_TEXT_CHARS`: a front matter that never closes is scanned to the end of the file
 * and must not be joined on the way.
 */
function* frontMatter(
  source: TextSource,
  keepText: boolean,
  signal: AbortSignal | undefined,
): Generator<void, { endLine: number; text: string } | undefined> {
  const none = { endLine: 0, text: "" };
  if (source.lineCount < 3) return none;
  const first = source.text(0, 1);
  if (!/^\uFEFF?---[ \t]*(?:\r\n|\r|\n)$/.test(first)) return none;
  let text = keepText ? first.replace(/^\uFEFF/, "") : "";
  let whole = keepText;
  for (const [a, b] of lineRanges(source, 1, source.lineCount)) {
    const chunk = source.text(a, b);
    let n = a;
    let found = -1;
    let closer = 0;
    eachLine(chunk, (s, e, next) => {
      // The closing line is the third line at the earliest: the regex needs a line end before it that the opener didn't use.
      if (n >= 2 && /^(?:---|\.\.\.)[ \t]*$/.test(chunk.slice(s, e))) {
        found = next;
        closer = n;
        return true;
      }
      n++;
      return false;
    });
    if (found >= 0)
      return { endLine: closer + 1, text: whole ? text + chunk.slice(0, found) : `${text}\n---\n` };
    if (keepText && text.length < FRONT_MATTER_TEXT_CHARS) text += chunk;
    else whole = false;
    yield;
    if (signal?.aborted) return undefined;
  }
  return none;
}

/** Whether line `text[s, e)` closes a fence of `len` or more `ch`: up to 3 spaces, the fence characters, then blanks only. */
function closesFence(text: string, s: number, e: number, ch: number, len: number): boolean {
  let i = s;
  while (i < e && i < s + 3 && text.charCodeAt(i) === 32) i++;
  const from = i;
  while (i < e && text.charCodeAt(i) === ch) i++;
  return i - from >= len && isBlank(text, i, e);
}

/** The line after the fence that starts at `startLine`, or the line count when it never closes. Scans by line. */
function* fenceEnd(
  source: TextSource,
  startLine: number,
  signal: AbortSignal | undefined,
): Generator<void, number | undefined> {
  const open = /^ {0,3}(`{3,}|~{3,})/.exec(source.text(startLine, startLine + 1));
  if (!open) return startLine + 1;
  const fence = open[1] as string;
  const ch = fence.charCodeAt(0);
  let n = startLine + 1;
  for (const [a, b] of lineRanges(source, startLine + 1, source.lineCount)) {
    const chunk = source.text(a, b);
    n = a;
    let end = -1;
    eachLine(chunk, (s, e) => {
      n++;
      if (closesFence(chunk, s, e, ch, fence.length)) {
        end = n;
        return true;
      }
      return false;
    });
    if (end >= 0) return end;
    yield;
    if (signal?.aborted) return undefined;
  }
  return source.lineCount;
}

/** markdown-it's HTML block starts 1 to 5, with the pattern that ends each; types 6 and 7 end at a blank line. */
const HTML_ENDS: readonly [RegExp, RegExp][] = [
  [/^ {0,3}<(?:script|pre|style|textarea)(?:\s|>|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^ {0,3}<!--/, /-->/],
  [/^ {0,3}<\?/, /\?>/],
  [/^ {0,3}<![A-Za-z]/, />/],
  [/^ {0,3}<!\[CDATA\[/, /\]\]>/],
];

/** The line after the HTML block that starts at `startLine`, or the line count when it never ends. */
function* htmlEnd(
  source: TextSource,
  startLine: number,
  signal: AbortSignal | undefined,
): Generator<void, number | undefined> {
  const first = source.text(startLine, startLine + 1);
  const kind = HTML_ENDS.find(([open]) => open.test(first));
  if (kind?.[1].test(first)) return startLine + 1;
  for (const [a, b] of lineRanges(source, startLine + 1, source.lineCount)) {
    const chunk = source.text(a, b);
    let n = a;
    let end = -1;
    eachLine(chunk, (s, e) => {
      n++;
      if (kind ? kind[1].test(chunk.slice(s, e)) : isBlank(chunk, s, e)) {
        // Types 1 to 5 end on the line with the closing pattern; types 6 and 7 end before the blank line.
        end = kind ? n : n - 1;
        return true;
      }
      return false;
    });
    if (end >= 0) return end;
    yield;
    if (signal?.aborted) return undefined;
  }
  return source.lineCount;
}

/**
 * Where a block with no cut point in it ends: before the first line at column 0 that follows a blank line. Nothing
 * continues across it but a list or quote, which read the same cut or not.
 */
function* uncuttableEnd(
  source: TextSource,
  startLine: number,
  signal: AbortSignal | undefined,
): Generator<void, number | undefined> {
  let afterBlank = false;
  for (const [a, b] of lineRanges(source, startLine + 1, source.lineCount)) {
    const chunk = source.text(a, b);
    let n = a;
    let end = -1;
    eachLine(chunk, (s, e) => {
      const blank = isBlank(chunk, s, e);
      const c = chunk.charCodeAt(s);
      if (afterBlank && !blank && c !== 32 && c !== 9) {
        end = n;
        return true;
      }
      afterBlank = blank;
      n++;
      return false;
    });
    if (end >= 0) return end;
    yield;
    if (signal?.aborted) return undefined;
  }
  return source.lineCount;
}

/**
 * The first pass over a Markdown or fwmd text: where its blocks start. A block is a top-level markdown-it block that
 * begins after a blank line (so what it means doesn't depend on what is above it), plus pieces cut out of blocks too long
 * to read at once. Reads the text in line ranges and never holds more than a chunk of it, and yields between steps.
 *
 * markdown-it sees about `chunkChars` of text at a time. The last two blocks of a chunk are held back and scanned again
 * with the next one, because they may go on in it (one held back was not enough in 3 of 12,000 random documents,
 * two in none of 400,000). A chunk that is one block is cut by what it is: a fence or HTML block is scanned by line;
 * a paragraph, list, quote or table is cut again at lines picked by their own content (so one typed letter changes one
 * piece, not all that follow).
 */
export function* markdownCuts(
  source: TextSource,
  fwmd: boolean,
  signal: AbortSignal | undefined,
): Generator<void, MarkdownCuts | undefined> {
  const fm = yield* frontMatter(source, fwmd, signal);
  if (!fm) return undefined;
  const total = source.lineCount;
  const frontMatterEnd = fm.endLine > 0 ? source.offsetAt(fm.endLine) : 0;
  const starts: number[] = [0];
  const oversize = new Map<number, Oversize>();
  const shapes = new Map<number, BlockShape>();
  const references = new Set<string>();
  const addCut = (offset: number): void => {
    if (offset > (starts[starts.length - 1] as number) && offset < source.length)
      starts.push(offset);
  };
  const isLong = (line: number): boolean =>
    source.offsetAt(line + 1) - source.offsetAt(line) > LIMITS.longLineChars;
  addCut(frontMatterEnd);

  let line = fm.endLine;
  // The front matter is blanked before markdown-it sees it, so the line after it counts as after a blank line.
  let prevBlank = true;
  let growth = 1;
  while (line < total) {
    if (signal?.aborted) return undefined;
    if (isLong(line)) {
      // One line that long is a block of its own, and is not given to markdown-it.
      addCut(source.offsetAt(line));
      oversize.set(source.offsetAt(line), "line");
      line++;
      addCut(source.offsetAt(line));
      prevBlank = false;
      continue;
    }
    const from = line;
    const g = growth;
    growth = 1;
    const limit = source.offsetAt(from) + LIMITS.chunkChars * g;
    let end = total;
    if (limit < source.length) {
      const at = source.lineAt(limit);
      end = isLong(at) ? at : at + 1;
    }
    if (end <= from) end = from + 1;
    const nextIsLong = end < total && isLong(end);

    let text = source.text(from, end);
    if (from === 0) text = text.replace(/^\uFEFF/, "");
    if (fwmd) text = text.replace(/^[ \t]*:::.*$/gm, (s) => s.replace(/[^\r\n]/g, " "));
    const lines = text.split(/\r\n|\r|\n/);
    const env: { references?: Record<string, unknown> } = {};
    const tops: Top[] = [];
    for (const t of md.parse(text, env)) {
      if (t.level === 0 && t.map) tops.push({ line: from + t.map[0], type: t.type });
    }
    for (const label of Object.keys(env.references ?? {})) references.add(label);
    yield;
    if (signal?.aborted) return undefined;

    const blankLine = (abs: number): boolean => isBlank(lines[abs - from] ?? "");
    const isCut = (t: Top): boolean =>
      t.line === 0 || (t.line > from ? blankLine(t.line - 1) : prevBlank);
    const cutAt = (t: Top): void => {
      if (isCut(t)) addCut(source.offsetAt(t.line));
    };
    const n = tops.length;
    const last = tops[n - 1];
    const scanned = last !== undefined && (last.type === "fence" || last.type === "html_block");
    const final = end >= total || (nextIsLong && !scanned);

    if (final || n === 0) {
      for (const t of tops) cutAt(t);
      // A chunk of nothing but blank lines and definitions (which make no block) goes to the block before it only
      // until that block is a chunk long: a cut between two definitions or two blank lines changes no meaning.
      if (
        n === 0 &&
        source.offsetAt(from) - (starts[starts.length - 1] as number) >= LIMITS.chunkChars
      )
        addCut(source.offsetAt(from));
      line = end;
      prevBlank = blankLine(end - 1);
      continue;
    }
    if (n >= 3) {
      for (let i = 0; i < n - 2; i++) cutAt(tops[i] as Top);
      line = (tops[n - 2] as Top).line;
      prevBlank = blankLine(line - 1);
      continue;
    }
    // One or two blocks fill the chunk.
    if (n === 2 && isCut(tops[1] as Top)) {
      cutAt(tops[0] as Top);
      line = (tops[1] as Top).line;
      prevBlank = true;
      continue;
    }
    cutAt(tops[0] as Top);
    const big = last as Top;
    if (scanned) {
      const e =
        big.type === "fence"
          ? yield* fenceEnd(source, big.line, signal)
          : yield* htmlEnd(source, big.line, signal);
      if (e === undefined) return undefined;
      shapes.set(source.offsetAt(big.line), big.type === "fence" ? "fence" : "html");
      line = e;
      prevBlank = false;
      continue;
    }
    // A paragraph, list, quote or table: cut again at lines chosen by their own content.
    const ok = cutLine(big.type);
    let lastCut = starts[starts.length - 1] as number;
    let picked = -1;
    for (let abs = big.line + 1; abs < end; abs++) {
      const l = lines[abs - from] ?? "";
      if (!ok(l)) continue;
      const at = source.offsetAt(abs);
      const trimmed = l.trim();
      if (pickCut(at - lastCut, lineHash(trimmed, 0, trimmed.length))) {
        addCut(at);
        lastCut = at;
        picked = abs;
      }
    }
    if (picked > from) {
      line = picked;
      prevBlank = blankLine(picked - 1);
      continue;
    }
    // Nothing to cut at yet. A paragraph, heading or rule that blank lines follow is done; else look at more of the block,
    // and if even that holds no cut point, take it whole up to the next place nothing continues across.
    if (
      (big.type === "paragraph_open" || big.type === "heading_open" || big.type === "hr") &&
      blankLine(end - 1)
    ) {
      line = end;
      prevBlank = true;
      continue;
    }
    if (g < LIMITS.maxChunkGrowth) {
      growth = g * 2;
      continue;
    }
    const e = yield* uncuttableEnd(source, big.line, signal);
    if (e === undefined) return undefined;
    line = e;
    prevBlank = false;
  }
  const lang = fwmd ? fwmdFrontMatter(fm.text.replace(/\r\n/g, "\n")) : undefined;
  return {
    starts,
    oversize,
    shapes,
    references,
    frontMatterEnd,
    vernacular: lang?.vernacular,
    analysis: lang?.analysis,
  };
}
