import { readMarkdownBlock, readScannedBlock } from "../markdown.ts";
import { plainSpans } from "../plain.ts";
import type { Diagnostic, Extraction } from "../types.ts";
import { blockPieces, type TextSource } from "./source.ts";
import type { Block, BlockOutline, Oversize } from "./types.ts";

export interface ReadOptions {
  /** Aborts the read at its next step (an edit, a close): the read then returns `undefined`. */
  readonly signal?: AbortSignal | undefined;
  /** Read a block that is too long to read by default (`Block.oversize`): the user's "check anyway". */
  readonly checkAnyway?: boolean | undefined;
}

/** What one block reads as: spans and diagnostics in file offsets, or why it was not read. */
export interface BlockReading extends Extraction {
  /** Set when the block was not read for being too long; `spans` is then empty. */
  readonly skipped?: Oversize;
}

const TOO_LONG: Record<Oversize, { code: string; message: string }> = {
  line: {
    code: "blocks.line-too-long",
    message:
      "This line is over 100,000 characters, so it was not checked. You can check it anyway.",
  },
  block: {
    code: "blocks.block-too-long",
    message:
      "This part is too long to check in one piece, so it was not checked. You can check it anyway.",
  },
  file: {
    code: "blocks.file-too-long",
    message:
      "This file is too long to check as you type, so it was not checked. You can check it anyway.",
  },
};

/** The text of `[start, end)` in file offsets, joined from ranges; `undefined` if `signal` aborts meanwhile. */
function joined(
  source: TextSource,
  start: number,
  end: number,
  signal: AbortSignal | undefined,
): string | undefined {
  const parts: string[] = [];
  for (const piece of blockPieces(source, start, end)) {
    if (signal?.aborted) return undefined;
    parts.push(piece);
  }
  return parts.join("");
}

/**
 * Reads block `index` of `outline`: its prose as spans, with offsets in the file, as `readMarkdown` and `readPlain` give
 * them for that stretch of it. Pure in the block's text and what its key names, so a block whose key is unchanged reads
 * as it did. A block over a limit is not read unless `checkAnyway`; it comes back with `skipped` and an info diagnostic.
 * Returns `undefined` when `options.signal` aborted before the read finished.
 */
export function readBlock(
  source: TextSource,
  outline: BlockOutline,
  index: number,
  options: ReadOptions = {},
): BlockReading | undefined {
  const { signal } = options;
  const block = outline.blocks[index] as Block | undefined;
  if (block === undefined || signal?.aborted) return undefined;
  if (block.oversize !== undefined && options.checkAnyway !== true) {
    const why = TOO_LONG[block.oversize];
    const d: Diagnostic = {
      severity: "info",
      code: why.code,
      message: why.message,
      raw: [block.start, block.end],
    };
    return { spans: [], diagnostics: [d], skipped: block.oversize };
  }
  const { format } = outline;
  let result: Extraction | undefined;
  switch (format.kind) {
    case "plain": {
      const text = joined(source, block.start, block.end, signal);
      result =
        text === undefined ? undefined : { spans: plainSpans(text, block.start), diagnostics: [] };
      break;
    }
    case "whole": {
      const text = joined(source, block.start, block.end, signal);
      result = text === undefined ? undefined : format.extractor.extract(text);
      break;
    }
    case "markdown":
    case "fwmd": {
      const fwmd = format.kind === "fwmd";
      if (block.shape !== undefined) {
        // A fence or HTML block has no prose, and may be as long as the file: look at its first line only.
        const bom = block.start === 0 ? 1 : 0;
        const head = source.text(source.lineAt(block.start), source.lineAt(block.start) + 1);
        result = readScannedBlock(
          bom === 1 ? head.replace(/^\uFEFF/, "") : head,
          () => joined(source, block.start, block.end, signal),
          block.start,
          fwmd,
          outline.vernacular,
        );
        break;
      }
      const text = joined(source, block.start, block.end, signal);
      if (text === undefined) break;
      result = readMarkdownBlock({
        text,
        start: block.start,
        fileLength: outline.length,
        fwmd,
        frontMatterEnd: outline.frontMatterEnd,
        vernacular: outline.vernacular,
        analysis: outline.analysis,
        openDivs: block.openDivs,
        definitions: block.definitions,
      });
      break;
    }
  }
  // An answer for a text that has changed since is not wanted.
  if (result === undefined || signal?.aborted) return undefined;
  return result;
}

/**
 * Reads every block in order and joins the results: the definition of reading a whole file. Yields after each block so a
 * driver can stop for the host. Returns `undefined` if `options.signal` aborted. Blocks that were skipped (too long)
 * add their diagnostic and no spans.
 */
export function* readBlocks(
  source: TextSource,
  outline: BlockOutline,
  options: ReadOptions = {},
): Generator<void, Extraction | undefined> {
  const spans: Extraction["spans"] = [];
  const diagnostics: Extraction["diagnostics"] = [];
  for (let i = 0; i < outline.blocks.length; i++) {
    const r = readBlock(source, outline, i, options);
    if (r === undefined) return undefined;
    for (const s of r.spans) spans.push(s);
    for (const d of r.diagnostics) diagnostics.push(d);
    yield;
  }
  return { spans, diagnostics };
}
