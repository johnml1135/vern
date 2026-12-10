import type { LineDoc, LinePos } from "./spell-lines.ts";

/** A text as the `LineDoc` the host helpers read: lines split at \n or \r\n, offsets counting the break. */
export function lineDoc(text: string): LineDoc {
  const starts: number[] = [0];
  const ends: number[] = [];
  for (const m of text.matchAll(/\r?\n/g)) {
    ends.push(m.index);
    starts.push(m.index + m[0].length);
  }
  ends.push(text.length);
  const posAt = (o: number): LinePos => {
    const off = Math.max(0, Math.min(o, text.length));
    let line = starts.length - 1;
    while (line > 0 && (starts[line] as number) > off) line--;
    return { line, character: off - (starts[line] as number) };
  };
  const offAt = (p: LinePos): number => {
    const line = Math.max(0, Math.min(p.line, starts.length - 1));
    return Math.min((starts[line] as number) + p.character, ends[line] as number);
  };
  return {
    lineCount: starts.length,
    lineAt: (line) => {
      const l = Math.max(0, Math.min(line, starts.length - 1));
      return {
        text: text.slice(starts[l] as number, ends[l] as number),
        range: { start: posAt(starts[l] as number), end: posAt(ends[l] as number) },
      };
    },
    positionAt: posAt,
    offsetAt: offAt,
  };
}
