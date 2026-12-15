// Scroll sync between the fwmd editor and the Guide preview. Pure, so it is unit-tested without VS Code.
import type { Block, GuideRead } from "@vern/fwmd";

/** Zero-based line of a source offset. */
export function lineOfOffset(text: string, offset: number): number {
  let line = 0;
  const end = Math.min(offset, text.length);
  for (let i = text.indexOf("\n"); i >= 0 && i < end; i = text.indexOf("\n", i + 1)) line++;
  return line;
}

/**
 * The zero-based first line of each block, in block order. A block with no source range starts where the
 * block before it started (line 0 for the first), so the result stays non-decreasing.
 */
export function blockStartLines(text: string, blocks: readonly Block[]): number[] {
  const out: number[] = [];
  let prev = 0;
  // One pass: a running line count up to `at`. A start before `at` cannot raise the (non-decreasing) result.
  let at = 0;
  let line = 0;
  for (const b of blocks) {
    if (b.range && b.range.start > at) {
      const end = Math.min(b.range.start, text.length);
      for (let i = text.indexOf("\n", at); i >= 0 && i < end; i = text.indexOf("\n", i + 1)) line++;
      at = b.range.start;
      prev = Math.max(prev, line);
    }
    out.push(prev);
  }
  return out;
}

/**
 * The first line of each block of a read Guide, in the lines of the file the editor shows (an export's blocks are
 * read from converted text, so each start is mapped back). Non-decreasing, even for an export that lists a section's
 * fields out of order.
 */
export function readStartLines(read: GuideRead): number[] {
  let prev = 0;
  return blockStartLines(read.text, read.document.blocks).map(
    (l) => (prev = Math.max(prev, read.sourceLine(l))),
  );
}

/** The block an editor line belongs to: the last block starting at or before it (the first one above all). */
export function blockAtLine(starts: readonly number[], line: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((starts[mid] ?? 0) <= line) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** The editor line a block starts at; undefined for a block that is not there. */
export function lineOfBlock(starts: readonly number[], block: number): number | undefined {
  return starts[block];
}
