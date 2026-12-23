import MarkdownIt from "markdown-it";
import { canCutBefore, type DocContext } from "../../vendor/markdown-it-fwmd/runs.js";
import { documentContext } from "../markdown.ts";
import { eachLine, isBlank } from "./scan-util.ts";
import { lineRanges, type TextSource } from "./source.ts";
import { type BlockShape, LIMITS, type Oversize } from "./types.ts";

/**
 * Only markdown-it's block step is used: it says where each top-level block starts, and which are fences or HTML. The
 * inline step, linkify and typography are off (none of it is read), so a step costs a parse of block structure alone.
 * Where a block may be cut off from the text before it is `canCutBefore`'s to say, not markdown-it's.
 */
const md = new MarkdownIt("commonmark").enable("table");
md.core.ruler.disable(["inline", "text_join", "linkify", "replacements", "smartquotes"], true);

/** What the first pass over a Markdown or fwmd text found: where blocks start, and what is known about them. */
export interface MarkdownCuts {
  /** Offsets where a block starts, ascending, the first 0. A block runs to the next one (the last to the end). */
  readonly starts: readonly number[];
  /** Blocks (by start offset) that are one line over `longLineChars`. */
  readonly oversize: ReadonlyMap<number, Oversize>;
  /** Blocks (by start offset) that are a fence or an HTML block and nothing else, found by scanning lines. */
  readonly shapes: ReadonlyMap<number, BlockShape>;
  readonly frontMatterEnd: number;
  readonly context: DocContext;
}

interface Top {
  line: number;
  type: string;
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
  const open = /^\uFEFF? {0,3}(`{3,}|~{3,})/.exec(source.text(startLine, startLine + 1));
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
  const first = source.text(startLine, startLine + 1).replace(/^\uFEFF/, "");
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
 * The fences and HTML blocks markdown-it finds in lines `[from, to)`, inside a list item or not: the line after each, by
 * the line it starts at. `from` must be a line it reads as the whole text does: the start of a top-level block.
 */
function rawBlocks(source: TextSource, from: number, to: number): Map<number, number> {
  const found = new Map<number, number>();
  for (const t of md.parse(source.text(from, to).replace(/^\uFEFF/, ""), {})) {
    if ((t.type === "fence" || t.type === "html_block") && t.map)
      found.set(from + t.map[0], from + t.map[1]);
  }
  return found;
}

/**
 * A list item marker with text after it. In column 0 it is in no list item, quote or paragraph that began earlier, so
 * a parse may start there. A number but 1 starts no list inside a paragraph.
 */
const ITEM = /(?:[-+*]|(\d{1,9})[.)])[ \t]+[^ \t\r\n]/y;

/**
 * How far a block too long for a chunk goes: to a line over the limit, to a fence or HTML block that goes on past what
 * was parsed (markdown-it must see it from its first line), or to the first line at column 0 after a blank line where
 * `cuttable` says a piece may start. It passes over the others here: handing each back to markdown-it would parse the
 * same chunk once for every item of a long list.
 *
 * `canCutBefore` does not look for fences and HTML blocks, so a line that may open one (up to 3 spaces in) is put to
 * markdown-it: it parses from the last top-level line to a chunk past the opener, once for all the openers in that
 * stretch.
 */
function* uncuttableEnd(
  source: TextSource,
  startLine: number,
  cuttable: (line: number, from: number, lines: string) => boolean,
  signal: AbortSignal | undefined,
): Generator<void, number | undefined> {
  let afterBlank = false;
  /**
   * The last line at column 0, a list item or after a blank line, that is in no fence or HTML block: a parse may start
   * there.
   */
  let sound = startLine;
  /** The line before is text at column 0 that is no list item: a paragraph may go on here. */
  let afterText = false;
  let raw = new Map<number, number>();
  /** `raw` holds every block that opens before this line. */
  let parsedTo = 0;
  /** The line after the fence or HTML block being passed over. */
  let inside = 0;
  for (const [a, b] of lineRanges(source, startLine + 1, source.lineCount)) {
    const chunk = source.text(a, b);
    let n = a;
    let end = -1;
    eachLine(chunk, (s, e) => {
      const blank = isBlank(chunk, s, e);
      let i = s;
      while (i < s + 3 && chunk.charCodeAt(i) === 32) i++;
      const c = chunk.charCodeAt(i);
      // 96 is a backtick, 126 a tilde, 60 `<`.
      const opens =
        ((c === 96 || c === 126) &&
          chunk.charCodeAt(i + 1) === c &&
          chunk.charCodeAt(i + 2) === c) ||
        c === 60;
      const first = chunk.charCodeAt(s);
      const candidate = n >= inside && !blank && first !== 32 && first !== 9 && afterBlank;
      let stop = e - s > LIMITS.longLineChars || (candidate && cuttable(n, a, chunk));
      if (!stop && opens && n >= inside) {
        if (n >= parsedTo) {
          const at = source.offsetAt(n);
          // Too far from a place to parse from: the opener is one.
          if (at - source.offsetAt(sound) > 2 * LIMITS.chunkChars) stop = true;
          else {
            const limit = Math.min(at + LIMITS.chunkChars, source.length);
            parsedTo = Math.max(n + 1, source.lineAt(limit) + 1);
            if (limit === source.length) parsedTo = source.lineCount;
            // A line over the limit is not given to markdown-it.
            else if (
              parsedTo > n + 1 &&
              source.offsetAt(parsedTo) - source.offsetAt(parsedTo - 1) > LIMITS.longLineChars
            )
              parsedTo--;
            raw = rawBlocks(source, sound, parsedTo);
          }
        }
        const after = raw.get(n);
        if (after !== undefined) {
          if (after >= parsedTo && parsedTo < source.lineCount) stop = true;
          else inside = after;
        }
      }
      if (stop) {
        end = n;
        return true;
      }
      ITEM.lastIndex = s;
      const marker = n >= inside ? ITEM.exec(chunk) : null;
      const item = marker !== null && (!afterText || (marker[1] ?? "1") === "1");
      if (candidate || item) sound = n;
      afterBlank = blank;
      afterText = !blank && first !== 32 && first !== 9 && marker === null;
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
 * The first pass over a Markdown or fwmd text: where its blocks start. A block is one or more top-level markdown-it
 * blocks, and starts only where `canCutBefore` says a piece may. Reads the text in line ranges and never holds more
 * than a chunk of it, and yields between steps.
 *
 * markdown-it sees about `chunkChars` of text at a time. The last two blocks of a chunk are held back and scanned again
 * with the next one, because they may go on in it (one held back was not enough in 3 of 12,000 random documents,
 * two in none of 400,000). A chunk that is one block is gone past: a fence or HTML block by scanning lines, anything
 * else by looking at more of it, and then to the next line that may start a block.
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
  const context = documentContext(fm.text, fwmd);
  context.bodyStart = frontMatterEnd;
  const starts: number[] = [0];
  const oversize = new Map<number, Oversize>();
  /** Fences and HTML blocks: where each starts, and the line after it. */
  const scannedBlocks: { start: number; endLine: number; shape: BlockShape }[] = [];
  const addCut = (offset: number): void => {
    if (offset > (starts[starts.length - 1] as number) && offset < source.length)
      starts.push(offset);
  };
  const isLong = (line: number): boolean =>
    source.offsetAt(line + 1) - source.offsetAt(line) > LIMITS.longLineChars;
  /** The lines of the chunk markdown-it is on, which most questions are about. */
  let chunk: { from: number; lines: string[] } = { from: 0, lines: [] };
  /**
   * Line `n`, counted from 1, without its line end: what `canCutBefore` reads. The front matter's lines are blank to
   * it, and a line over the limit is just a line of text: it is never read.
   */
  const lineAt = (n: number): string | undefined => {
    const line = n - 1;
    if (line >= total) return undefined;
    if (line < fm.endLine) return "";
    const known = line - chunk.from;
    if (known >= 0 && known < chunk.lines.length) return chunk.lines[known];
    return isLong(line) ? "x" : source.text(line, n).replace(/[\r\n]+$/, "");
  };
  const cutBefore = (line: number): void => {
    const at = source.offsetAt(line);
    if (at > (starts[starts.length - 1] as number) && canCutBefore(line + 1, lineAt) === "yes")
      addCut(at);
  };
  /** Whether a piece may start at `line`, one of the lines of `text`, which starts at line `from`. */
  const cuttable = (line: number, from: number, text: string): boolean => {
    if (chunk.from !== from) chunk = { from, lines: text.split(/\r\n|\r|\n/) };
    return canCutBefore(line + 1, lineAt) === "yes";
  };
  // The front matter is a block of its own, which the parser reads as nothing.
  addCut(frontMatterEnd);

  let line = fm.endLine;
  let growth = 1;
  while (line < total) {
    if (signal?.aborted) return undefined;
    if (isLong(line)) {
      // One line that long is a block of its own, and is not given to markdown-it: vern's limit, whatever is around it.
      addCut(source.offsetAt(line));
      oversize.set(source.offsetAt(line), "line");
      line++;
      addCut(source.offsetAt(line));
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
    chunk = { from, lines: text.split(/\r\n|\r|\n/, end - from) };
    const tops: Top[] = [];
    for (const t of md.parse(text, {})) {
      if (t.level === 0 && t.map) tops.push({ line: from + t.map[0], type: t.type });
    }
    yield;
    if (signal?.aborted) return undefined;

    const n = tops.length;
    const last = tops[n - 1];
    const scanned = last !== undefined && (last.type === "fence" || last.type === "html_block");
    const final = end >= total || (nextIsLong && !scanned);

    if (final || n === 0) {
      for (const t of tops) cutBefore(t.line);
      line = end;
      continue;
    }
    if (n >= 3) {
      for (let i = 0; i < n - 2; i++) cutBefore((tops[i] as Top).line);
      line = (tops[n - 2] as Top).line;
      continue;
    }
    // One or two blocks fill the chunk.
    cutBefore((tops[0] as Top).line);
    const big = last as Top;
    if (scanned) {
      cutBefore(big.line);
      const e =
        big.type === "fence"
          ? yield* fenceEnd(source, big.line, signal)
          : yield* htmlEnd(source, big.line, signal);
      if (e === undefined) return undefined;
      const shape = big.type === "fence" ? "fence" : "html";
      scannedBlocks.push({ start: source.offsetAt(big.line), endLine: e, shape });
      line = e;
      continue;
    }
    if (big.line > from) {
      cutBefore(big.line);
      line = big.line;
      continue;
    }
    // A paragraph, heading or rule that blank lines follow is done; else look at more of the block, and if even that
    // does not end it, go to the next line that may start one.
    if (
      (big.type === "paragraph_open" || big.type === "heading_open" || big.type === "hr") &&
      isBlank(lineAt(end) ?? "")
    ) {
      line = end;
      continue;
    }
    if (g < LIMITS.maxChunkGrowth) {
      growth = g * 2;
      continue;
    }
    const e = yield* uncuttableEnd(source, big.line, cuttable, signal);
    if (e === undefined) return undefined;
    cutBefore(e < total ? e : from);
    line = e;
  }
  // A fence or HTML block is one only if the block that starts with it holds nothing else.
  const shapes = new Map<number, BlockShape>();
  let next = 0;
  for (const { start, endLine, shape } of scannedBlocks) {
    while (next < starts.length && (starts[next] as number) < start) next++;
    if (starts[next] !== start) continue;
    let end = starts[next + 1] ?? source.length;
    const after = Math.min(source.offsetAt(endLine), end);
    while (end > after && isBlank(lineAt(source.lineAt(end - 1) + 1) ?? "")) {
      end = source.offsetAt(source.lineAt(end - 1));
    }
    if (end <= after) shapes.set(start, shape);
    yield;
  }
  return { starts, oversize, shapes, frontMatterEnd, context };
}
