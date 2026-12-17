import { divStackAfter, isGlossOpen } from "../markdown.ts";
import { Hasher } from "./hash.ts";
import { type MarkdownCuts, markdownCuts, normalizeLabel } from "./scan-markdown.ts";
import { eachLine, hashSteps, isBlank, lineHash, pickCut } from "./scan-util.ts";
import { blockPieces, lineRanges, type TextSource } from "./source.ts";
import { type Block, type BlockFormat, type BlockOutline, LIMITS, type Oversize } from "./types.ts";

export interface ScanOptions {
  /** Aborts the scan at its next step (an edit, a close): the scan then returns `undefined`. */
  readonly signal?: AbortSignal | undefined;
  /**
   * Whatever else a block's reading depends on and the text does not say (the checks, languages and case policy that
   * go to PanGloss): mixed into every key, so a change of it renames every block.
   */
  readonly context?: string | undefined;
}

/** What the first pass leaves for the second, which names the blocks. */
type Cuts = MarkdownCuts;

const NO_REFERENCES: ReadonlySet<string> = new Set();
const NO_MAP: ReadonlyMap<number, never> = new Map<number, never>();

/**
 * Plain text: a block is a paragraph, the lines up to a blank line. One over `chunkChars` is cut again at lines and
 * words picked by their own content, as markdown paragraphs are; a line over `longLineChars` is a block of its own.
 */
function* plainCuts(
  source: TextSource,
  signal: AbortSignal | undefined,
): Generator<void, Cuts | undefined> {
  const starts: number[] = [0];
  const oversize = new Map<number, Oversize>();
  const addCut = (offset: number): void => {
    if (offset > (starts[starts.length - 1] as number) && offset < source.length)
      starts.push(offset);
  };
  let afterBlank = false;
  let paraStart = 0;
  // Cut points picked inside a paragraph are kept back until it is known to be too long for one block.
  let pending: number[] = [];
  let long = false;
  let lastPick = 0;
  const newParagraph = (at: number): void => {
    addCut(at);
    paraStart = at;
    lastPick = at;
    pending = [];
    long = false;
  };
  const pick = (at: number, hash: number, bits: number): void => {
    if (!pickCut(at - lastPick, hash, bits)) return;
    lastPick = at;
    if (long) addCut(at);
    else pending.push(at);
  };
  const noteLength = (at: number): void => {
    if (long || at - paraStart <= LIMITS.chunkChars) return;
    long = true;
    for (const p of pending) addCut(p);
    pending = [];
  };
  for (const [a, b] of lineRanges(source, 0, source.lineCount)) {
    if (signal?.aborted) return undefined;
    const base = source.offsetAt(a);
    if (b === a + 1 && source.offsetAt(b) - base > LIMITS.longLineChars) {
      addCut(base);
      oversize.set(base, "line");
      addCut(source.offsetAt(b));
      afterBlank = false;
      paraStart = source.offsetAt(b);
      lastPick = paraStart;
      pending = [];
      long = false;
      continue;
    }
    const chunk = source.text(a, b);
    eachLine(chunk, (s, e) => {
      const at = base + s;
      if (isBlank(chunk, s, e)) {
        // A run of blank lines belongs to the paragraph before it, but a block never holds more than a chunk of them.
        noteLength(at);
        if (at - (starts[starts.length - 1] as number) >= LIMITS.chunkChars) addCut(at);
        afterBlank = true;
        return false;
      }
      if (afterBlank) {
        newParagraph(at);
        afterBlank = false;
      } else {
        noteLength(at);
        pick(at, lineHash(chunk, s, e), 6);
      }
      // Inside a line: after a word whose own hash says so (one in 256), for a paragraph that is one long line.
      if (e - s > LIMITS.minPieceChars) {
        let i = s;
        while (i < e) {
          while (i < e && chunk.charCodeAt(i) !== 32 && chunk.charCodeAt(i) !== 9) i++;
          const gap = i;
          while (i < e && (chunk.charCodeAt(i) === 32 || chunk.charCodeAt(i) === 9)) i++;
          if (i >= e || i === gap) break;
          let w = i;
          while (w < e && chunk.charCodeAt(w) !== 32 && chunk.charCodeAt(w) !== 9) w++;
          noteLength(base + i);
          pick(base + i, lineHash(chunk, i, w), 8);
        }
      }
      return false;
    });
    yield;
  }
  return { starts, oversize, shapes: NO_MAP, references: NO_REFERENCES, frontMatterEnd: 0 };
}

const LABEL = /\[((?:[^[\]\\]|\\[\s\S])*)\]/g;

/**
 * The second pass: reads every block once more, in pieces, to name it (a hash of its text and of everything its
 * reading depends on), find the link definitions it uses and the `:::` divs open at its start.
 */
function* identify(
  source: TextSource,
  format: BlockFormat,
  cuts: Cuts,
  context: string,
  signal: AbortSignal | undefined,
): Generator<void, Block[] | undefined> {
  const markdownLike = format.kind === "markdown" || format.kind === "fwmd";
  const fwmd = format.kind === "fwmd";
  const lang = { vernacular: cuts.vernacular, analysis: cuts.analysis };
  const meta = fwmd ? `${cuts.vernacular ?? ""}\u0001${cuts.analysis ?? ""}` : "";
  const blocks: Block[] = [];
  let divs: readonly (string | undefined)[] = [];
  const { starts } = cuts;
  for (let i = 0; i < starts.length; i++) {
    if (signal?.aborted) return undefined;
    const start = starts[i] as number;
    const end = starts[i + 1] ?? source.length;
    const text = new Hasher();
    const used = new Set<string>();
    const openDivs = divs;
    const shape =
      cuts.shapes.get(start) ??
      (start === 0 && cuts.frontMatterEnd > 0 && end === cuts.frontMatterEnd
        ? "front-matter"
        : undefined);
    for (const piece of blockPieces(source, start, end)) {
      yield* hashSteps(text, piece);
      if (signal?.aborted) return undefined;
      if (fwmd && piece.includes(":::")) {
        const after = divStackAfter(piece, lang, divs);
        if (after.length !== divs.length || after.some((l, k) => l !== divs[k])) divs = after;
      }
      if (markdownLike && shape === undefined && cuts.references.size > 0 && piece.includes("[")) {
        for (const m of piece.matchAll(LABEL)) {
          const label = normalizeLabel(m[1] as string);
          if (cuts.references.has(label)) used.add(label);
        }
      }
    }
    const definitions = [...used].sort();
    // Everything the reading depends on and the text does not say: the format (for a whole-file format, which extractor
    // and its limit), the block's shape (front matter reads as nothing where the same text elsewhere is a heading), the
    // languages, the definitions the block uses, and the caller's own context.
    const formatId =
      format.kind === "whole" ? `whole:${format.extractor.id}:${format.limit}` : format.kind;
    const key = new Hasher()
      .update(
        `${formatId}\u0000${shape ?? ""}\u0000${context}\u0000${meta}\u0000${definitions.join("\u0001")}\u0000`,
      )
      .update(`${openDivs.map((l) => l ?? "").join("\u0001")}\u0000${text.digest()}`)
      .digest();
    let oversize = cuts.oversize.get(start);
    if (oversize === undefined && format.kind !== "whole" && end - start > LIMITS.blockMaxChars) {
      // A fence or HTML block is scanned by line and never read, however long, but a gloss fence is read whole: it
      // is held to the same limit as any block, or a fence left open near the top of a file would join the file.
      const gloss =
        fwmd &&
        shape === "fence" &&
        isGlossOpen(source.text(source.lineAt(start), source.lineAt(start) + 1));
      if (shape === undefined || gloss) oversize = "block";
    }
    blocks.push({
      start,
      end,
      key,
      ...(oversize === undefined ? {} : { oversize }),
      ...(shape === undefined ? {} : { shape }),
      definitions,
      openDivs,
    });
    yield;
  }
  return blocks;
}

/**
 * Scans a text into blocks: a generator that yields every few KB of work, so a driver (`drive`) can stop for the host
 * between steps, and returns the outline, or `undefined` when `options.signal` aborted first. It reads `source` in
 * line ranges only and never joins them.
 */
export function* scanBlocks(
  source: TextSource,
  format: BlockFormat,
  options: ScanOptions = {},
): Generator<void, BlockOutline | undefined> {
  const { signal } = options;
  let cuts: Cuts | undefined;
  switch (format.kind) {
    case "plain":
      cuts = yield* plainCuts(source, signal);
      break;
    case "markdown":
    case "fwmd":
      cuts = yield* markdownCuts(source, format.kind === "fwmd", signal);
      break;
    case "whole":
      cuts = {
        starts: [0],
        oversize: new Map<number, Oversize>(source.length > format.limit ? [[0, "file"]] : []),
        shapes: NO_MAP,
        references: NO_REFERENCES,
        frontMatterEnd: 0,
      };
      break;
  }
  if (cuts === undefined || signal?.aborted) return undefined;
  const blocks =
    source.length === 0 ? [] : yield* identify(source, format, cuts, options.context ?? "", signal);
  if (blocks === undefined) return undefined;
  return {
    format,
    length: source.length,
    blocks,
    frontMatterEnd: cuts.frontMatterEnd,
    vernacular: cuts.vernacular,
    analysis: cuts.analysis,
    indexAt(offset) {
      // -1 for a text with no block (an empty one): there is no block to hold any offset.
      if (blocks.length === 0) return -1;
      let lo = 0;
      let hi = blocks.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if ((blocks[mid] as Block).start <= offset) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    },
  };
}
