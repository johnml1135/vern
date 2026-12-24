import type { DivStack, DocContext, Inside } from "../../vendor/markdown-it-fwmd/runs.js";
import type { Extractor } from "../types.ts";
import type { CutRun } from "./cut-run.ts";

/** Book, chapter, and verse active where a USFM block begins (ADR 0005 §2). */
export interface UsfmBlockContext {
  readonly book?: string | undefined;
  readonly chapter?: string | undefined;
  readonly verse?: string | undefined;
}

/** How a text is cut into blocks and read. `whole` formats (XML, JSON, code) are one block. */
export type BlockFormat =
  | { readonly kind: "plain" }
  | { readonly kind: "markdown" }
  | { readonly kind: "fwmd" }
  | { readonly kind: "usfm" }
  | {
      readonly kind: "whole";
      readonly extractor: Extractor;
      /** Longer than this many characters: not read unless the caller says "check anyway". `Infinity`: always read. */
      readonly limit: number;
    };

/**
 * Why a block is not read unless the caller says "check anyway" (`ReadOptions.checkAnyway`). The UI shows a notice
 * for it.
 * - `line`: one line over `LONG_LINE_CHARS`, which can't be cut; it is a block of its own.
 * - `block`: a block over `BLOCK_MAX_CHARS` that no safe cut was found in (not a fence or HTML block, which are scanned by line).
 * - `file`: a whole-file format over its limit.
 */
export type Oversize = "line" | "block" | "file";

/**
 * A block that is never cut again and is not prose in Markdown: a fenced code block, HTML, or the front matter. Scanned by
 * line, so it can be as long as the file; reading it costs no parse.
 */
export type BlockShape = "fence" | "html" | "front-matter";

/** One block of a text: a stretch that is read, hashed and checked by itself. Blocks tile the text exactly. */
export interface Block {
  readonly start: number;
  readonly end: number;
  /** Names the block's reading: its text and everything the reading depends on. Equal keys read equal. */
  readonly key: string;
  readonly oversize?: Oversize;
  readonly shape?: BlockShape;
  /** Normalised labels of the link reference definitions the block uses (put before its text when it is read). */
  readonly definitions: readonly string[];
  /** The `:::` divs open where the block starts, outermost first (fwmd). */
  readonly openDivs: DivStack;
  /** The list or table the block starts inside of (Markdown, fwmd): `inside` of a `findCuts` cut. */
  readonly inside?: Inside;
  /** The active book, chapter, and verse where a USFM block starts (ADR 0005 §2). */
  readonly usfmContext?: UsfmBlockContext;
}

/** What one scan of a text found. Immutable; a new scan makes a new one. */
export interface BlockOutline {
  readonly format: BlockFormat;
  readonly length: number;
  readonly blocks: readonly Block[];
  /** File offset where the front matter ends, 0 when there is none (Markdown, fwmd). */
  readonly frontMatterEnd: number;
  /** The front matter as the parser reads it (Markdown, fwmd). */
  readonly context?: DocContext | undefined;
  /** The front matter's `vernacular` and `analysis` tags (fwmd). */
  readonly vernacular?: string | undefined;
  readonly analysis?: string | undefined;
  /** The long runs this scan cut with `findCuts`, for the next scan to search again only where the text changed. */
  readonly runs?: readonly CutRun[];
  /** The index of the block holding `offset`; -1 when the text has no block (it is empty). */
  indexAt(offset: number): number;
}

/** Sizes and limits, with where each comes from. All are characters (UTF-16 units). */
export const LIMITS = {
  /** Text given to markdown-it at once (design.md: "chunks of about 16 KB"; round 2 B: every shape stays under 70 ms at 3.5x slower). */
  chunkChars: 16 * 1024,
  /** A chunk that is one block with nowhere to cut is doubled once, to this many times `chunkChars`, before the block is scanned by line. */
  maxChunkGrowth: 2,
  /** Hashing and scanning by line stop to let the host run after this many characters. */
  stepChars: 16 * 1024,
  /** A block longer than this is not read (`oversize: "block"`), unless it is a fence or HTML block. */
  blockMaxChars: 64 * 1024,
  /**
   * The same for Markdown and fwmd, where FieldWorks Markdown gives no cut point in a long paragraph, quote, footnote
   * or list with a `{...}` line, so one block can be this long in an ordinary file (#616). Higher would let the
   * parser's two unstepped calls (`readDefinitions`, `advanceDivs`) and its read step pass 100 ms on very short lines.
   * A long list, table or indented text is cut by `findCuts` and does not come near it.
   */
  markdownBlockMaxChars: 128 * 1024,
  /** A piece cut out of a long block is at least this long ... */
  minPieceChars: 1024,
  /** ... and at most about this long (the first cut point after it is taken). */
  maxPieceChars: 12 * 1024,
  /**
   * A run of Markdown longer than this, in characters or lines, is not given to `findCuts`, which parses it in one step.
   * The step goes by the lines: at these sizes it stays about 100 ms on a loaded machine (CPU time, load 72 on 20 CPUs:
   * 89 ms for 512 KB of ordinary list items, 97 ms for 18,700 lines of very short ones). Up to them, a long list, table
   * or indented text is read in pieces of at most `maxPieceChars`, or near it.
   */
  markdownCutMaxChars: 512 * 1024,
  markdownCutMaxLines: 20_000,
  /** One line over this is its own block, flagged `line` (design.md: "a single line over 100 KB can't be cut"). */
  longLineChars: 100_000,
  /** A whole-file format over this is not read unless asked (design.md: XML, JSON, code over 100 KB). */
  wholeFileChars: 100_000,
} as const;
