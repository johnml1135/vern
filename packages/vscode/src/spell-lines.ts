/** Line arithmetic for range-limited spell checking (#103). Pure: a `vscode.TextDocument` fits `LineDoc`. */
import type { Span } from "./open-documents.ts";
import type { TextEdit } from "./sweep-blocks.ts";

export interface LinePos {
  line: number;
  character: number;
}

export interface LineDoc {
  readonly lineCount: number;
  lineAt(line: number): { text: string; range: { start: LinePos; end: LinePos } };
  positionAt(offset: number): LinePos;
  offsetAt(position: LinePos): number;
}

/** Whole lines with their line break (two offsets for CRLF), so checked neighbours join into one span. */
export function alignToLines(doc: LineDoc, [a, b]: Span): Span {
  const first = doc.lineAt(doc.positionAt(a).line);
  const lastLine = doc.positionAt(b).line;
  const next = lastLine + 1;
  return [
    doc.offsetAt(first.range.start),
    next < doc.lineCount
      ? doc.offsetAt(doc.lineAt(next).range.start)
      : doc.offsetAt(doc.lineAt(lastLine).range.end),
  ];
}

/** What marks a language: brackets and braces, `lang=`, `.v`, `.a`, a `:::` div fence, a front matter fence. */
const MARKUP = /[{}[\]]|lang=|\.[va]\b|^:::|^---/;

/** The text holds language markup (a deleted piece of it could have changed spans on other lines). */
export const hasMarkup = (text: string): boolean => new RegExp(MARKUP.source, "m").test(text);

/**
 * Whether an edit may change a language span's effect on other lines: its lines (in the text as it is now) hold
 * markup, or it is in the front matter (file level languages). Wide on purpose: a miss leaves a stale verdict.
 */
export function touchesMarkup(doc: LineDoc, e: TextEdit): boolean {
  const first = doc.positionAt(e.start).line;
  const last = doc.positionAt(e.start + e.newLength).line;
  for (let l = first; l <= last; l++) if (MARKUP.test(doc.lineAt(l).text)) return true;
  if (doc.lineCount > 0 && doc.lineAt(0).text.startsWith("---"))
    for (let l = 1; l < doc.lineCount; l++)
      if (doc.lineAt(l).text.startsWith("---")) return first <= l;
  return false;
}
