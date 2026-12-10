/** Offset arithmetic for range-limited spell checking (#103). Pure: no `vscode`. */

/** A half-open offset range [start, end). */
export type Span = readonly [number, number];

/** One text change in the document's coordinates before it: `oldLength` characters at `start` became `newLength`. */
export interface TextEdit {
  start: number;
  oldLength: number;
  newLength: number;
}

/** Sorted, non-empty spans with overlapping and touching ones joined. */
export function mergeSpans(spans: readonly Span[]): Span[] {
  const out: [number, number][] = [];
  for (const [a, b] of [...spans].filter(([x, y]) => y > x).sort((p, q) => p[0] - q[0])) {
    const prev = out[out.length - 1];
    if (prev && a <= prev[1]) prev[1] = Math.max(prev[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** The parts of `from` that `minus` does not cover. */
export function subtractSpans(from: readonly Span[], minus: readonly Span[]): Span[] {
  const cut = mergeSpans(minus);
  const out: Span[] = [];
  for (const [a, b] of mergeSpans(from)) {
    let at = a;
    for (const [x, y] of cut) {
      if (y <= at || x >= b) continue;
      if (x > at) out.push([at, x]);
      at = Math.max(at, y);
    }
    if (at < b) out.push([at, b]);
  }
  return out;
}

/** `spans` after `edit`: text before it stays, text after it moves, the replaced text is no longer in any span. */
export function applyEditToSpans(spans: readonly Span[], edit: TextEdit): Span[] {
  const oldEnd = edit.start + edit.oldLength;
  const delta = edit.newLength - edit.oldLength;
  const out: Span[] = [];
  for (const [a, b] of spans) {
    if (a < edit.start) out.push([a, Math.min(b, edit.start)]);
    if (b > oldEnd) out.push([Math.max(a, oldEnd) + delta, b + delta]);
  }
  // A span the edit sits inside is cut in two, with the new text between them in neither.
  return mergeSpans(out);
}

/** Items with `start` and `end` after `edit`: those it touches are dropped, later ones move. */
export function applyEditToItems<T extends { start: number; end: number }>(
  items: readonly T[],
  edit: TextEdit,
): T[] {
  const oldEnd = edit.start + edit.oldLength;
  const delta = edit.newLength - edit.oldLength;
  const out: T[] = [];
  for (const it of items) {
    if (it.end <= edit.start) out.push(it);
    else if (it.start >= oldEnd) out.push({ ...it, start: it.start + delta, end: it.end + delta });
  }
  return out;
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
