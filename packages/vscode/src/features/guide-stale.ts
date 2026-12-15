// What a large Guide's outline, folds and lenses show while its next read is still on the way (#264): the last ones,
// carried through the edits made since, instead of a blank list on every key.
import type { FoldRange, GuideOutline, OutlineSymbol } from "./guide-outline.ts";

/** A change VS Code reports: a range of the text before the change, and what replaced it. */
export interface LineChange {
  start: { line: number; character: number };
  end: { line: number; character: number };
  text: string;
}

const newlines = (s: string): number => {
  let n = 0;
  for (let i = s.indexOf("\n"); i >= 0; i = s.indexOf("\n", i + 1)) n++;
  return n;
};

/** Where a line goes after the changes (each in the coordinates of the text before it, in the order they apply). */
export function mapLine(line: number, changes: readonly LineChange[]): number {
  let at = line;
  for (const c of changes) {
    const delta = newlines(c.text) - (c.end.line - c.start.line);
    if (at > c.end.line) at += delta;
    else if (at > c.start.line)
      at = Math.max(c.start.line, Math.min(at, c.start.line + newlines(c.text)));
    else if (
      at === c.start.line &&
      c.start.character === 0 &&
      c.end.line === c.start.line &&
      c.text.endsWith("\n")
    )
      at += delta;
  }
  return Math.max(0, at);
}

const mapSymbol = (s: OutlineSymbol, changes: readonly LineChange[]): OutlineSymbol => {
  const line = mapLine(s.line, changes);
  return {
    ...s,
    line,
    endLine: Math.max(line, mapLine(s.endLine, changes)),
    children: s.children.map((c) => mapSymbol(c, changes)),
  };
};

export function mapOutline(o: GuideOutline, changes: readonly LineChange[]): GuideOutline {
  const folds: FoldRange[] = [];
  for (const f of o.folds) {
    const start = mapLine(f.start, changes);
    const end = mapLine(f.end, changes);
    if (end > start) folds.push({ ...f, start, end });
  }
  return { symbols: o.symbols.map((s) => mapSymbol(s, changes)), folds };
}

export function mapLensLines<T extends { line: number }>(
  lenses: readonly T[],
  changes: readonly LineChange[],
): T[] {
  return lenses.map((l) => ({ ...l, line: mapLine(l.line, changes) }));
}
