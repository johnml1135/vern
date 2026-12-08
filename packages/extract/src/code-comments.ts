import { hasLetter, isDirective, looksLikeCode } from "./code-prose.ts";
import { literalUnits, stripNestedMarkers, stripXmlDoc, trimLines } from "./code-units.ts";
import type { Unit } from "./offset-map.ts";

export type CommentFamily = "c" | "hash";

export interface CommentNode {
  start: number;
  end: number;
}

interface LineComment extends CommentNode {
  markerEnd: number;
  doc: boolean;
  /** Marker spelling; adjacent comments merge only when it matches. */
  marker: string;
  standalone: boolean;
}

const NEWLINE = /^(\r\n|\n|\r)/;

/** Units for a block comment: opener, closer and the leading `*` of each line are markup. */
function blockUnits(raw: string, n: CommentNode): Unit[] {
  const text = raw.slice(n.start, n.end);
  if (/^\/\*+\/$/.test(text)) return [];
  let a = n.start + (/^\/\*[*!]*/.exec(text) as RegExpExecArray)[0].length;
  let b = n.end;
  if (text.endsWith("*/")) {
    b -= 2;
    while (b > a && raw[b - 1] === "*") b--;
  }
  if (b < a) b = a;
  const out: Unit[] = [];
  let first = true;
  while (a <= b) {
    let eol = a;
    while (eol < b && raw[eol] !== "\n" && raw[eol] !== "\r") eol++;
    let s = a;
    if (!first) {
      // leading blanks then one `*` followed by a blank or the line end; "*bold*" is emphasis
      let k = s;
      while (k < eol && (raw[k] === " " || raw[k] === "\t")) k++;
      if (raw[k] === "*" && (k + 1 >= eol || raw[k + 1] === " " || raw[k + 1] === "\t")) s = k + 1;
    }
    out.push(...literalUnits(raw, s, eol));
    if (eol >= b) break;
    const nl = NEWLINE.exec(raw.slice(eol, eol + 2)) as RegExpExecArray;
    out.push({ text: "\n", raw: eol, rawLength: nl[0].length });
    a = eol + nl[0].length;
    first = false;
  }
  return out;
}

function lineComment(raw: string, n: CommentNode, family: CommentFamily): LineComment | null {
  const text = raw.slice(n.start, n.end);
  const m = (family === "c" ? /^\/\/[/!]*/ : /^#+/).exec(text);
  if (!m) return null;
  let ls = n.start;
  while (ls > 0 && raw[ls - 1] !== "\n" && raw[ls - 1] !== "\r") ls--;
  return {
    ...n,
    markerEnd: n.start + m[0].length,
    doc: family === "c" && /^\/\/[/!]/.test(text),
    marker: m[0],
    standalone: /^[ \t]*$/.test(raw.slice(ls, n.start)),
  };
}

/**
 * Units for each prose comment. Runs of standalone line comments of one kind (`//` or `///`, `#`)
 * on adjacent lines are one paragraph block; their markers and indentation are markup, and the line
 * breaks between them stay as "\n". Block comments drop `/*`, `*\/` and the leading `*` of each line.
 */
export interface CommentOptions {
  family: CommentFamily;
  /** C# `///`: tags are markup and entities decode. */
  xmlDoc: boolean;
  /** Rust: block comments nest, so inner markers are markup. */
  nested: boolean;
  /** Called for a block comment with no closing `*\/`. */
  onUnterminated?: (node: CommentNode) => void;
}

export function commentGroups(
  raw: string,
  nodes: readonly CommentNode[],
  { family, xmlDoc, nested, onUnterminated }: CommentOptions,
): Unit[][] {
  const result: Unit[][] = [];
  const push = (units: Unit[], doc: boolean) => {
    const cleaned = trimLines(doc && xmlDoc ? stripXmlDoc(units) : units);
    const text = cleaned.map((u) => u.text).join("");
    if (hasLetter(text) && (doc || !looksLikeCode(text))) result.push(cleaned);
  };
  let group: LineComment[] = [];
  const flush = () => {
    if (group.length === 0) return;
    const units: Unit[] = [];
    group.forEach((c, i) => {
      if (i > 0) {
        const prev = group[i - 1] as LineComment;
        const nl = NEWLINE.exec(raw.slice(prev.end, c.start)) as RegExpExecArray;
        units.push({ text: "\n", raw: prev.end, rawLength: nl[0].length });
      }
      units.push(...literalUnits(raw, c.markerEnd, c.end));
    });
    push(units, (group[0] as LineComment).doc);
    group = [];
  };
  for (const node of nodes) {
    // Some grammars (Rust) include the line break in a line comment's range.
    let end = node.end;
    while (end > node.start && (raw[end - 1] === "\n" || raw[end - 1] === "\r")) end--;
    const n = { start: node.start, end };
    const text = raw.slice(n.start, n.end);
    if (family === "hash" && n.start === 0 && text.startsWith("#!")) continue;
    if (family === "c" && text.startsWith("/*")) {
      flush();
      if (!/^\/\*+\/$/.test(text) && !text.endsWith("*/")) onUnterminated?.(n);
      let units = blockUnits(raw, n);
      if (nested) units = stripNestedMarkers(units);
      const first = units.map((u) => u.text).join("");
      if (!isDirective(first)) push(units, /^\/\*[*!]/.test(text));
      continue;
    }
    const lc = lineComment(raw, n, family);
    if (!lc) continue;
    if (isDirective(raw.slice(lc.markerEnd, lc.end))) {
      flush();
      continue;
    }
    const prev = group[group.length - 1];
    const adjacent =
      prev?.standalone &&
      lc.standalone &&
      prev.marker === lc.marker &&
      /^(\r\n|\n|\r)[ \t]*$/.test(raw.slice(prev.end, lc.start));
    if (!adjacent) flush();
    group.push(lc);
  }
  flush();
  return result;
}
