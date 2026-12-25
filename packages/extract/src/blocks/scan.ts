import {
  advanceDivs,
  type Cut,
  type DivStack,
  type DocContext,
  type FenceState,
  type Inside,
  normalizeLabel,
  readDefinitions,
} from "../../vendor/markdown-it-fwmd/runs.js";
import { isBlockCutMarker, SKIP_LINE } from "../usfm-markers.ts";
import { blockCuts, type CutRun, runCuts } from "./cut-run.ts";
import { Hasher } from "./hash.ts";
import { holdsGloss } from "./read.ts";
import { type MarkdownCuts, markdownCuts } from "./scan-markdown.ts";
import { eachLine, hashSteps, isBlank, lineHash, pickCut } from "./scan-util.ts";
import { blockPieces, lineRanges, type TextSource } from "./source.ts";
import {
  type Block,
  type BlockFormat,
  type BlockOutline,
  type BlockShape,
  LIMITS,
  type Oversize,
  type UsfmBlockContext,
} from "./types.ts";

export interface ScanOptions {
  /** Aborts the scan at its next step (an edit, a close): the scan then returns `undefined`. */
  readonly signal?: AbortSignal | undefined;
  /**
   * Whatever else a block's reading depends on and the text does not say (the checks, languages and case policy that
   * go to PanGloss): mixed into every key, so a change of it renames every block.
   */
  readonly context?: string | undefined;
  /**
   * The outline of an earlier text of this document: a long list or table is then searched for cuts only around what
   * changed. The answer is the same without it.
   */
  readonly previous?: BlockOutline | undefined;
}

/** What the first pass leaves for the second, which names the blocks. */
type Cuts = Omit<MarkdownCuts, "context"> & {
  readonly context?: DocContext | undefined;
  readonly usfmContexts?: ReadonlyMap<number, UsfmBlockContext>;
};

const NO_MAP: ReadonlyMap<number, never> = new Map<number, never>();

const USFM_MARKER_AT = /^\\(\+?)([A-Za-z][A-Za-z0-9]*)(-[se])?(\*?)/;
const USFM_ARG_AT = /^[ \t]+([^\s\\]+)/;

/**
 * USFM: cuts at markers SIL Machine's stylesheet classifies as paragraph, chapter (`\c`), or book
 * (`\id`) markers — never `\tr` or `\v` (ADR 0005 §2). Reads line ranges without joining the file
 * and records the active `{ book, chapter, verse }` context at every block start.
 */
function* usfmCuts(
  source: TextSource,
  signal: AbortSignal | undefined,
): Generator<void, Cuts | undefined> {
  const starts: number[] = [0];
  const oversize = new Map<number, Oversize>();
  const usfmContexts = new Map<number, UsfmBlockContext>();
  let book: string | undefined;
  let chapter: string | undefined;
  let verse: string | undefined;
  const snap = (): UsfmBlockContext => ({
    ...(book !== undefined ? { book } : {}),
    ...(chapter !== undefined ? { chapter } : {}),
    ...(verse !== undefined ? { verse } : {}),
  });
  usfmContexts.set(0, snap());

  const addCut = (offset: number): void => {
    if (offset > (starts[starts.length - 1] as number) && offset < source.length) {
      starts.push(offset);
      usfmContexts.set(offset, snap());
    }
  };

  for (const [a, b] of lineRanges(source, 0, source.lineCount)) {
    if (signal?.aborted) return undefined;
    const base = source.offsetAt(a);
    if (b === a + 1 && source.offsetAt(b) - base > LIMITS.longLineChars) {
      addCut(base);
      oversize.set(base, "line");
      addCut(source.offsetAt(b));
      continue;
    }
    const chunk = source.text(a, b);
    let skipToEol = false;
    let pos = 0;
    while (pos < chunk.length) {
      const bs = chunk.indexOf("\\", pos);
      if (bs < 0) break;
      if (skipToEol) {
        const nl = chunk.indexOf("\n", pos);
        if (nl >= 0 && nl < bs) {
          skipToEol = false;
          pos = nl + 1;
          continue;
        }
        const m = USFM_MARKER_AT.exec(chunk.slice(bs, bs + 40));
        if (m?.[1] !== "" || m[3] !== undefined || m[4] === "*") {
          pos = bs + 1;
          continue;
        }
        const name = m[2] as string;
        if (!isBlockCutMarker(name) && name !== "v") {
          pos = bs + m[0].length;
          continue;
        }
        // In USFM a line break is ordinary whitespace, so a paragraph, chapter, book or verse
        // marker ends a SKIP_LINE even without a newline.
        skipToEol = false;
      }
      const m = USFM_MARKER_AT.exec(chunk.slice(bs, bs + 40));
      if (!m) {
        pos = bs + 1;
        continue;
      }
      const nested = m[1] as string;
      const name = m[2] as string;
      const milestone = m[3] as string | undefined;
      const closing = m[4] as string;
      const afterMarker = bs + m[0].length;
      if (closing === "*" || milestone !== undefined || nested !== "") {
        pos = afterMarker;
        continue;
      }
      if (isBlockCutMarker(name)) {
        if (name === "id") {
          const arg = USFM_ARG_AT.exec(chunk.slice(afterMarker, afterMarker + 32));
          book = arg ? arg[1] : undefined;
          chapter = undefined;
          verse = undefined;
        } else if (name === "c") {
          const arg = USFM_ARG_AT.exec(chunk.slice(afterMarker, afterMarker + 32));
          chapter = arg ? arg[1] : undefined;
          verse = undefined;
        }
        const at = base + bs;
        // Skip only an opening BOM before the very first marker so block 0 stays at offset 0.
        if (at === 0 || (at === 1 && chunk.charCodeAt(0) === 0xfeff && base === 0)) {
          usfmContexts.set(0, snap());
        } else {
          addCut(at);
        }
      } else if (name === "v") {
        const arg = USFM_ARG_AT.exec(chunk.slice(afterMarker, afterMarker + 32));
        if (arg) verse = arg[1];
      }
      if (SKIP_LINE.has(name)) {
        skipToEol = true;
      }
      pos = afterMarker;
    }
    yield;
  }
  return { starts, oversize, shapes: NO_MAP, frontMatterEnd: 0, usfmContexts };
}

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
  return { starts, oversize, shapes: NO_MAP, frontMatterEnd: 0 };
}

const LABEL = /\[((?:[^[\]\\]|\\[\s\S])*)\]/g;

/** What one block holds, before its key is made: the definitions the whole file has are known only at the end. */
interface Found {
  start: number;
  end: number;
  digest: string;
  /** Labels in the block's square brackets, as written: those that are definitions are part of its key. */
  labels: Set<string>;
  openDivs: DivStack;
  inside: Inside | undefined;
  shape: BlockShape | undefined;
}

/** A line that may close a `:::` div, also inside a quote. */
const DIV_CLOSER = /^[ \t>]*:::+[ \t]*$/m;

const sameDivs = (a: DivStack, b: DivStack): boolean =>
  a.length === b.length && a.every((d, i) => d.fence === b[i]?.fence && d.lang === b[i]?.lang);

/** A run cut into blocks: the run, and where each block after the first starts. */
interface Cutting {
  readonly run: CutRun;
  readonly picked: readonly Cut[];
}

/** The earlier run this one was, by its text, else by where it starts or how far from the end it ends. */
function earlierRun(
  previous: BlockOutline | undefined,
  start: number,
  text: string,
  length: number,
): CutRun | undefined {
  const runs = previous?.runs ?? [];
  const after = length - start - text.length;
  return (
    runs.find((r) => r.text === text) ??
    runs.find((r) => r.start === start) ??
    runs.find((r) => (previous as BlockOutline).length - r.start - r.text.length === after)
  );
}

/** Cuts the run `[start, end)` with `findCuts`, searching again only where it differs from the earlier scan's. */
function* cutRun(
  source: TextSource,
  [start, end]: [number, number],
  context: DocContext,
  divs: DivStack,
  meta: string,
  { signal, previous }: ScanOptions,
): Generator<void, Cutting | undefined> {
  const parts: string[] = [];
  for (const piece of blockPieces(source, start, end)) {
    parts.push(piece);
    yield;
    if (signal?.aborted) return undefined;
  }
  const text = parts.join("");
  const basis = `${meta}\u0000${JSON.stringify(divs)}`;
  const old = earlierRun(previous, start, text, source.length);
  const cuts = yield* runCuts({ start, text, context, divs }, basis, old, signal);
  if (cuts === undefined) return undefined;
  const picked = yield* blockCuts(text, cuts);
  return { run: { start, text, basis, cuts }, picked };
}

/**
 * The second pass: reads every block once more, in pieces, to name it (a hash of its text and of everything its
 * reading depends on), find the link and footnote definitions of the file and the `:::` divs open at each block.
 * The parser says which divs and which code fence are open; a block never ends inside a fence. A block too long for
 * one piece is cut where `findCuts` says.
 */
function* identify(
  source: TextSource,
  format: BlockFormat,
  cuts: Cuts,
  options: ScanOptions,
  runs: CutRun[],
): Generator<void, Block[] | undefined> {
  const { signal } = options;
  const context = options.context ?? "";
  const doc = cuts.context;
  const meta = doc
    ? [doc.fwmd, doc.version, doc.vernacular, doc.analysis].map((v) => v ?? "").join("\u0001")
    : "";
  const definitions = new Set<string>();
  const found: Found[] = [];
  let divs: DivStack = [];
  const { starts } = cuts;
  let i = 0;
  while (i < starts.length) {
    if (signal?.aborted) return undefined;
    const start = starts[i] as number;
    let end = starts[i + 1] ?? source.length;
    i++;
    let shape =
      cuts.shapes.get(start) ??
      (start === 0 && cuts.frontMatterEnd > 0 && end === cuts.frontMatterEnd
        ? "front-matter"
        : undefined);
    // A `:::` that closes a div also ends a code fence or HTML block inside it, so prose can follow: the parser reads
    // such a block.
    if (divs.length > 0 && (shape === "html" || shape === "fence")) {
      for (const piece of blockPieces(source, start, end)) {
        if (DIV_CLOSER.test(piece)) {
          shape = undefined;
          break;
        }
        yield;
      }
    }

    if (
      doc !== undefined &&
      shape === undefined &&
      !cuts.oversize.has(start) &&
      end - start > LIMITS.maxPieceChars &&
      end - start <= LIMITS.markdownCutMaxChars &&
      source.lineAt(end) - source.lineAt(start) <= LIMITS.markdownCutMaxLines
    ) {
      const cutting = yield* cutRun(source, [start, end], doc, divs, meta, options);
      if (cutting === undefined) return undefined;
      const { run, picked } = cutting;
      if (picked.length > 0) {
        const froms: Cut[] = [{ offset: 0, line: 1, divs }, ...picked];
        const blocks: Found[] = [];
        const defined: string[] = [];
        let after = divs;
        let fence: FenceState | undefined;
        for (let k = 0; k < froms.length; k++) {
          const from = froms[k] as Cut;
          const to = froms[k + 1]?.offset ?? run.text.length;
          const piece = run.text.slice(from.offset, to);
          const text = new Hasher();
          yield* hashSteps(text, piece);
          const labels = new Set<string>();
          if (piece.includes("["))
            for (const m of piece.matchAll(LABEL)) labels.add(m[1] as string);
          const at = {
            context: doc,
            offset: start + from.offset,
            divs: from.divs,
            ...(from.inside ? { inside: from.inside } : {}),
          };
          if (piece.includes("]:")) defined.push(...readDefinitions(piece, at));
          // Every other piece is followed by a cut, which says the divs there and is in no fence.
          if (k === froms.length - 1) {
            after = from.divs;
            if (/```|~~~/.test(piece) || (doc.fwmd && piece.includes(":::")))
              ({ divs: after, fence } = advanceDivs(piece, at));
          }
          blocks.push({
            start: start + from.offset,
            end: start + to,
            digest: text.digest(),
            labels,
            openDivs: from.divs,
            inside: from.inside,
            shape: undefined,
          });
          yield;
          if (signal?.aborted) return undefined;
        }
        // Still in a code fence: what follows belongs to this run, which is read again as one block below.
        if (!fence || i >= starts.length) {
          for (const label of defined) definitions.add(label);
          found.push(...blocks);
          runs.push(run);
          divs = after;
          continue;
        }
      } else runs.push(run);
    }

    const text = new Hasher();
    const labels = new Set<string>();
    const openDivs = divs;
    let fence: FenceState | undefined;
    let from = start;
    for (;;) {
      // A long fence is passed over line range by line range; any other block is given to the parser whole.
      const whole: string[] = [];
      let marks = false;
      let defines = false;
      for (const piece of blockPieces(source, from, end)) {
        yield* hashSteps(text, piece);
        if (signal?.aborted) return undefined;
        if (doc === undefined || shape === "html" || shape === "front-matter") continue;
        if (piece.includes("[")) for (const m of piece.matchAll(LABEL)) labels.add(m[1] as string);
        defines ||= piece.includes("]:");
        marks ||= /```|~~~/.test(piece) || (doc.fwmd && piece.includes(":::"));
        if (shape === "fence") {
          if (!marks && !fence) continue;
          const after = advanceDivs(piece, { context: doc, offset: from, divs, fence });
          fence = after.fence;
          if (!sameDivs(divs, after.divs)) divs = after.divs;
        } else whole.push(piece);
      }
      if (doc !== undefined && shape !== "fence" && (marks || defines || fence)) {
        const block = whole.join("");
        const at = { context: doc, offset: from, divs, fence };
        if (defines) for (const label of readDefinitions(block, at)) definitions.add(label);
        if (marks || fence) {
          // Each of the two parses the whole block, which the parser has no stepped form for: not both in one step.
          if (defines) yield;
          const after = advanceDivs(block, at);
          fence = after.fence;
          if (!sameDivs(divs, after.divs)) divs = after.divs;
        }
        if (signal?.aborted) return undefined;
      }
      // The parser is still inside a code fence: what follows belongs to this block.
      if (!fence || i >= starts.length) break;
      from = end;
      end = starts[i + 1] ?? source.length;
      i++;
      shape = undefined;
    }
    found.push({
      start,
      end,
      digest: text.digest(),
      labels,
      openDivs,
      inside: undefined,
      shape,
    });
    yield;
  }
  const blocks: Block[] = [];
  for (const { start, end, digest, labels, openDivs, inside, shape } of found) {
    const used =
      definitions.size === 0
        ? []
        : [...new Set([...labels].map(normalizeLabel).filter((l) => definitions.has(l)))].sort();
    // Everything the reading depends on and the text does not say: the format (for a whole-file format, which extractor
    // and its limit), the block's shape (front matter reads as nothing where the same text elsewhere is a heading), the
    // front matter, the open divs, the definitions the block uses, and the caller's own context.
    const formatId =
      format.kind === "whole" ? `whole:${format.extractor.id}:${format.limit}` : format.kind;
    const usfmContext = cuts.usfmContexts?.get(start);
    const usfmMeta = usfmContext
      ? `${usfmContext.book ?? ""}\u0001${usfmContext.chapter ?? ""}\u0001${usfmContext.verse ?? ""}`
      : "";
    const key = new Hasher()
      .update(
        `${formatId}\u0000${shape ?? ""}\u0000${context}\u0000${meta}\u0000${usfmMeta}\u0000${used.join("\u0001")}\u0000`,
      )
      .update(`${openDivs.map((d) => `${d.fence}:${d.lang ?? ""}`).join("\u0001")}\u0000`)
      .update(`${inside ? JSON.stringify(inside) : ""}\u0000${digest}`)
      .digest();
    let oversize = cuts.oversize.get(start);
    const markdown = format.kind === "markdown" || format.kind === "fwmd";
    const limit = markdown ? LIMITS.markdownBlockMaxChars : LIMITS.blockMaxChars;
    if (oversize === undefined && format.kind !== "whole" && end - start > limit) {
      // A fence or HTML block is scanned by line and never read, however long, but a gloss fence is read whole: it
      // is held to the same limit as any block, or a fence left open near the top of a file would join the file.
      const line = source.lineAt(start);
      const gloss =
        doc?.fwmd === true && shape === "fence" && holdsGloss(source.text(line, line + 1));
      if (shape === undefined || gloss) oversize = "block";
    }
    blocks.push({
      start,
      end,
      key,
      ...(oversize === undefined ? {} : { oversize }),
      ...(shape === undefined ? {} : { shape }),
      definitions: used,
      openDivs,
      ...(inside ? { inside } : {}),
      ...(usfmContext ? { usfmContext } : {}),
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
    case "usfm":
      cuts = yield* usfmCuts(source, signal);
      break;
    case "whole":
      cuts = {
        starts: [0],
        oversize: new Map<number, Oversize>(source.length > format.limit ? [[0, "file"]] : []),
        shapes: NO_MAP,
        frontMatterEnd: 0,
      };
      break;
  }
  if (cuts === undefined || signal?.aborted) return undefined;
  const runs: CutRun[] = [];
  const blocks = source.length === 0 ? [] : yield* identify(source, format, cuts, options, runs);
  if (blocks === undefined) return undefined;
  return {
    format,
    length: source.length,
    blocks,
    runs,
    frontMatterEnd: cuts.frontMatterEnd,
    context: cuts.context,
    vernacular: cuts.context?.vernacular,
    analysis: cuts.context?.analysis,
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
