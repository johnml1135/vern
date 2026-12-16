// Carrying a block list through edits (#455), for text where a block never spans lines: the edits since the list was built are
// composed into a few replaced regions; the blocks no region touches are kept and moved, the others are dropped, and the
// consumer reads only the lines of the regions again.

import type { Span } from "./open-documents.ts";
import type { Block } from "./sweep.ts";

/** One text change in the document's coordinates before it: `oldLength` characters at `start` became `newLength`. */
export interface TextEdit {
  start: number;
  oldLength: number;
  newLength: number;
}

/** Edits as VS Code reports them (all in the old text) in the order that applies one after another. */
export function sequential(edits: readonly TextEdit[]): TextEdit[] {
  let shift = 0;
  return [...edits]
    .sort((p, q) => p.start - q.start)
    .map((e) => {
      const out = { ...e, start: e.start + shift };
      shift += e.newLength - e.oldLength;
      return out;
    });
}

/** Old text [os, oe) became new text [ns, ne). Sorted, apart from each other. */
export interface Region {
  os: number;
  oe: number;
  ns: number;
  ne: number;
}

const WORK_STEP = 8192;

/** `regions` after `edit` (offsets in the text as it is now; edits arrive one after another). */
export function addEdit(regions: readonly Region[], edit: TextEdit): Region[] {
  const s = edit.start;
  const t = s + edit.oldLength;
  const d = edit.newLength - edit.oldLength;
  let i = 0;
  let before = 0;
  while (i < regions.length && (regions[i] as Region).ne < s) {
    const r = regions[i] as Region;
    before += r.ne - r.ns - (r.oe - r.os);
    i++;
  }
  let j = i;
  while (j < regions.length && (regions[j] as Region).ns <= t) j++;
  const later = regions.slice(j).map((r) => ({ ...r, ns: r.ns + d, ne: r.ne + d }));
  let merged: Region;
  if (i === j) {
    const os = s - before;
    merged = { os, oe: os + edit.oldLength, ns: s, ne: s + edit.newLength };
  } else {
    const first = regions[i] as Region;
    const last = regions[j - 1] as Region;
    const os = s < first.ns ? s - before : first.os;
    const oe = t > last.ne ? last.oe + (t - last.ne) : last.oe;
    const a = Math.min(first.ns, s);
    const b = Math.max(last.ne, t);
    merged = { os, oe, ns: a, ne: b + d };
  }
  return [...regions.slice(0, i), merged, ...later];
}

/** Sorted ranges with overlapping and touching ones joined. */
export function mergeRanges(ranges: readonly Span[]): Span[] {
  const out: [number, number][] = [];
  for (const [a, b] of [...ranges].sort((p, q) => p[0] - q[0])) {
    const prev = out[out.length - 1];
    if (prev && a <= prev[1]) prev[1] = Math.max(prev[1], b);
    else out.push([a, b]);
  }
  return out;
}

/**
 * The blocks that no region touches, at their new offsets, in steps of `WORK_STEP`. Undefined: `current` said stale.
 * A block touches a region when they overlap or meet.
 */
export async function mapBlocks(
  old: readonly Block[],
  regions: readonly Region[],
  current: () => boolean,
): Promise<Block[] | undefined> {
  const out: Block[] = [];
  let p = 0;
  let shift = 0;
  for (let i = 0; i < old.length; i++) {
    const b = old[i] as Block;
    while (p < regions.length && (regions[p] as Region).oe < b.start) {
      const r = regions[p] as Region;
      shift += r.ne - r.ns - (r.oe - r.os);
      p++;
    }
    const r = regions[p];
    if (!(r && r.os <= b.end))
      out.push(shift === 0 ? b : { start: b.start + shift, end: b.end + shift, key: b.key });
    if ((i + 1) % WORK_STEP === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (!current()) return undefined;
    }
  }
  return out;
}
