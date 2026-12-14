// Pre-pass: finds the constructs CommonMark lacks (fenced divs, pipe tables, bracketed spans, attribute
// blocks after links, ^sup^ and ~sub~) and masks them with symbol characters of the SAME length, so
// micromark sees plain text and every source offset stays valid. Tokens remember what was masked.
import { type AttrBlock, scanAttributes } from "./attributes.ts";

export type TokenKind =
  | "open"
  | "close"
  | "link"
  | "sup-open"
  | "sup-close"
  | "sub-open"
  | "sub-close";

export interface Token {
  kind: TokenKind;
  /** Source offset of the masked region. */
  start: number;
  end: number;
  /** For "close" and "link": the attribute block. Offsets in the source. */
  attrs?: AttrBlock;
  /** True when the token sits in a pipe-table row, where `\|` is a pipe. */
  inTable: boolean;
}

export interface PreFinding {
  id: string;
  message: string;
  start: number;
  end: number;
  fix?: string;
}

export interface DivInfo {
  open: { start: number; end: number };
  close?: { start: number; end: number };
  /** The text after the colons on the opening line. */
  head: string;
  headStart: number;
  /** Offsets of the content (between the fence lines). */
  contentStart: number;
  contentEnd: number;
}

export interface TableInfo {
  start: number;
  end: number;
  /** Line start offsets of header, delimiter and body rows. */
  lines: { start: number; end: number }[];
}

export interface Prepass {
  /** Same length as the source; what micromark parses. */
  masked: string;
  /** The text with only the div fences blanked (for slicing tables and divs). */
  work: string;
  tokens: Map<string, Token[]>;
  /** Symbols standing for a literal character that would otherwise start a block mid-paragraph. */
  literals: Map<string, string>;
  divs: DivInfo[];
  tables: TableInfo[];
  findings: PreFinding[];
  filler: string;
}

const blankKeepNewlines = (s: string) => s.replace(/[^\n]/g, " ");

export const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function* symbolPool(avoid: Set<string>): Generator<string> {
  for (let c = 0x2190; c < 0x2c00; c++) {
    const ch = String.fromCharCode(c);
    if (/^\p{S}$/u.test(ch) && !avoid.has(ch)) yield ch;
  }
}

function paragraphEnd(src: string, from: number): number {
  // A list item also ends the text before it: "$" in two bullets is not one math span.
  const m = /\n[ \t]*\n|\n(?:[-*+]|\d{1,9}[.)]) /.exec(src.slice(from));
  return m ? from + m.index : src.length;
}

/** Position just after a link destination that starts at "(" (offset of the "("), or -1. */
function destinationEnd(src: string, open: number, limit: number): number {
  let i = open + 1;
  while (i < limit && /[ \t\n]/.test(src[i] ?? "")) i++;
  if (src[i] === "<") {
    while (i < limit && src[i] !== ">" && src[i] !== "\n") i++;
    if (src[i] !== ">") return -1;
    i++;
  } else {
    let depth = 0;
    while (i < limit) {
      const c = src[i];
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === " " || c === "\n" || c === "\t") break;
      if (c === "(") depth++;
      else if (c === ")") {
        if (depth === 0) break;
        depth--;
      }
      i++;
    }
  }
  while (i < limit && /[ \t\n]/.test(src[i] ?? "")) i++;
  const q = src[i];
  if (q === '"' || q === "'") {
    i++;
    while (i < limit && src[i] !== q) i += src[i] === "\\" ? 2 : 1;
    i++;
    while (i < limit && /[ \t\n]/.test(src[i] ?? "")) i++;
  }
  return src[i] === ")" ? i + 1 : -1;
}

export function prepass(src: string): Prepass {
  const findings: PreFinding[] = [];
  const avoid = new Set<string>(src);
  const pool = symbolPool(avoid);
  const filler = pool.next().value as string;
  const litPool: string[] = [];
  for (let k = 0; k < 8; k++) litPool.push(pool.next().value as string);
  const literals = new Map<string, string>();
  const ids: string[] = [];
  for (const ch of pool) {
    ids.push(ch);
    if (ids.length >= 1800) break;
  }
  let used = 0;
  const tokens = new Map<string, Token[]>();
  const alloc = (t: Token): string => {
    const ch = ids[used++ % ids.length] ?? filler;
    const list = tokens.get(ch);
    if (list) list.push(t);
    else tokens.set(ch, [t]);
    return ch;
  };

  // Lines.
  const lines: { start: number; end: number; text: string }[] = [];
  {
    let s = 0;
    for (;;) {
      const e = src.indexOf("\n", s);
      if (e < 0) {
        lines.push({ start: s, end: src.length, text: src.slice(s) });
        break;
      }
      lines.push({ start: s, end: e, text: src.slice(s, e) });
      s = e + 1;
    }
  }

  // Fenced code regions (never scanned) and div fences.
  const codeLine = new Array<boolean>(lines.length).fill(false);
  const divs: DivInfo[] = [];
  const out = src.split("");
  const blank = (a: number, b: number) => {
    for (let i = a; i < b; i++) if (out[i] !== "\n") out[i] = " ";
  };
  {
    let fence: { ch: string; len: number } | null = null;
    let current: DivInfo | null = null;
    let quietClose = false;
    for (let n = 0; n < lines.length; n++) {
      const ln = lines[n];
      if (!ln) continue;
      if (fence) {
        codeLine[n] = true;
        const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(ln.text);
        if (close && (close[1] ?? "")[0] === fence.ch && (close[1] ?? "").length >= fence.len)
          fence = null;
        continue;
      }
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(ln.text);
      if (open) {
        fence = { ch: (open[1] ?? "")[0] ?? "`", len: (open[1] ?? "").length };
        codeLine[n] = true;
        continue;
      }
      const f = /^ {0,3}(:{3,})[ \t]*(.*?)[ \t]*:*[ \t]*$/.exec(ln.text);
      if (!f) continue;
      const colons = f[1] ?? ":::";
      const head = (f[2] ?? "").trim();
      const prev = n > 0 ? (lines[n - 1]?.text ?? "") : "";
      const prevBlank = prev.trim() === "";
      const colonStart = ln.start + ln.text.indexOf(colons);
      if (head === "") {
        // A closing fence.
        if (current) {
          current.close = { start: ln.start, end: ln.end };
          current.contentEnd = ln.start;
          blank(ln.start, ln.end);
          current = null;
        } else if (quietClose) {
          quietClose = false;
        } else {
          findings.push({
            id: "fwmd.syntax.unsupported-markup",
            message: "A `:::` line with no div to close is text.",
            start: ln.start,
            end: ln.end,
            fix: `\\${ln.text}`,
          });
        }
        continue;
      }
      if (current) {
        findings.push({
          id: "fwmd.syntax.unsupported-markup",
          message: "A div inside a div has no counterpart.",
          start: ln.start,
          end: ln.end,
          fix: `\\${ln.text}`,
        });
        continue;
      }
      if (head.startsWith("{")) {
        // FWMD R-L1-14: a malformed attribute block is not read, so the fence is text, and so is its closing fence.
        const at = scanAttributes(src, ln.start + ln.text.indexOf("{"), ln.end);
        if (at.closed && !at.wellFormed) {
          quietClose = true;
          continue;
        }
      }
      if (!prevBlank) {
        // A `:::` line straight after a paragraph line is text in Pandoc.
        const prevIsFence = divs.at(-1)?.close?.end === (lines[n - 1]?.end ?? -2);
        if (!prevIsFence) {
          findings.push({
            id: "fwmd.syntax.unsupported-markup",
            message:
              "A div fence straight after a paragraph line is text; add a blank line before it.",
            start: ln.start,
            end: ln.end,
            fix: `\n${ln.text}`,
          });
          quietClose = true;
          continue;
        }
      }
      void colonStart;
      current = {
        open: { start: ln.start, end: ln.end },
        head: ln.text.slice(ln.text.indexOf(colons) + colons.length).trim(),
        headStart: ln.start + ln.text.indexOf(colons) + colons.length,
        contentStart: ln.end + 1,
        contentEnd: src.length,
      };
      divs.push(current);
      blank(ln.start, ln.end);
    }
    for (const d of divs) {
      if (!d.close) {
        findings.push({
          id: "fwmd.syntax.unclosed-mark",
          message: "A div that is never closed.",
          start: d.open.start,
          end: d.open.start + 3,
        });
      }
    }
  }
  const work = out.join("");

  // Pipe tables.
  const tables: TableInfo[] = [];
  const tableLine = new Array<boolean>(lines.length).fill(false);
  for (let n = 0; n + 1 < lines.length; n++) {
    if (codeLine[n] || tableLine[n]) continue;
    const head = work.slice(lines[n]?.start ?? 0, lines[n]?.end ?? 0);
    const delim = work.slice(lines[n + 1]?.start ?? 0, lines[n + 1]?.end ?? 0);
    if (!/(^|[^\\])\|/.test(head) || head.trim() === "") continue;
    if (!(delim.includes("-") && DELIMITER_ROW.test(delim))) continue;
    const prevText = n > 0 ? work.slice(lines[n - 1]?.start ?? 0, lines[n - 1]?.end ?? 0) : "";
    if (n > 0 && prevText.trim() !== "" && !tableLine[n - 1]) continue;
    const info: TableInfo = { start: lines[n]?.start ?? 0, end: 0, lines: [] };
    let k = n;
    for (; k < lines.length; k++) {
      const t = work.slice(lines[k]?.start ?? 0, lines[k]?.end ?? 0);
      if (t.trim() === "" || codeLine[k]) break;
      tableLine[k] = true;
      info.lines.push({ start: lines[k]?.start ?? 0, end: lines[k]?.end ?? 0 });
    }
    info.end = lines[k - 1]?.end ?? info.start;
    tables.push(info);
    n = k;
  }
  const inTableAt = (off: number) => tables.some((t) => off >= t.start && off < t.end);

  const lineOf = (off: number) => {
    let lo = 0;
    let hi = lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((lines[mid]?.start ?? 0) <= off) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  // Block starts that Pandoc and CommonMark read differently, and constructs only Pandoc reads.
  {
    const litFor = (orig: string): string => {
      for (const [k, v] of literals) if (v === orig) return k;
      const k = litPool.shift() ?? filler;
      literals.set(k, orig);
      return k;
    };
    const neutralize = (off: number) => {
      const orig = out[off] ?? "";
      out[off] = litFor(orig);
    };
    let prevKind: "blank" | "para" | "list" | "quote" | "heading" = "blank";
    const lineText = (n: number) => work.slice(lines[n]?.start ?? 0, lines[n]?.end ?? 0);
    const flag = (n: number, message: string, fix: string) =>
      findings.push({
        id: "fwmd.syntax.unsupported-markup",
        message,
        start: lines[n]?.start ?? 0,
        end: lines[n]?.end ?? 0,
        fix,
      });
    for (let n = 0; n < lines.length; n++) {
      if (codeLine[n] || tableLine[n]) {
        prevKind = "blank";
        continue;
      }
      const t = lineText(n);
      if (t.trim() === "") {
        prevKind = "blank";
        continue;
      }
      const startOff = (lines[n]?.start ?? 0) + (t.length - t.trimStart().length);
      const atStart = prevKind === "blank";
      const heading = /^ {0,3}#{1,6}(\s|$)/.test(t);
      const quote = /^ {0,3}>/.test(t);
      const thematic = /^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(t);
      const bullet = !thematic && /^ {0,3}[-+*]\s+\S/.test(t);
      const ordered = /^ {0,3}\d{1,9}[.)]\s/.test(t);
      if (atStart) {
        const fl =
          /^( {0,3})(?:(\((?:\d+|[a-z]|[A-Z]|[ivxlcdm]+|[IVXLCDM]+|@\w*)\))|((?:[a-z]|[A-Z]|[ivxlcdm]+|[IVXLCDM]+|#|@\w*)([.)])))( +|$)/.exec(
            t,
          );
        if (fl && (fl[5] ?? "") !== "") {
          const full = fl[2] ?? fl[3] ?? "";
          const spaces = (fl[5] ?? "").length;
          const needsTwo = fl[4] === "." && /^[A-Z]$/.test(full.slice(0, -1));
          if (!needsTwo || spaces >= 2) {
            const at = (fl[1] ?? "").length;
            const cut = fl[2] ? at : at + full.length - 1;
            flag(
              n,
              "A Pandoc list marker has no counterpart.",
              `${t.slice(0, cut)}\\${t.slice(cut)}`,
            );
          }
        }
        if (/^ {0,3}\|\s/.test(t)) flag(n, "A line block has no counterpart.", `\\${t}`);
        if (
          /^\+[-=+]+\+\s*$/.test(t) &&
          /^\s*\|/.test(n + 1 < lines.length ? lineText(n + 1) : "")
        ) {
          flag(n, "A grid table has no counterpart.", `\\${t}`);
        }
        if (/^\s{0,3}\[[^\]\n]+\]:\s*\S/.test(t))
          flag(n, "A reference definition has no counterpart.", `\\${t.trimStart()}`);
        if (/^Table:/.test(t)) {
          const near = tables.some((tb) => {
            const endLine = lineOf(tb.end);
            const startLine = lineOf(tb.start);
            return n - endLine <= 2 || startLine - n <= 2;
          });
          if (near) flag(n, "A table caption has no counterpart.", t.replace("Table:", "Table\\:"));
        }
      } else if (prevKind === "para" && /^[:~]\s/.test(t)) {
        flag(n, "A definition line has no counterpart.", `\\${t}`);
      }
      if (prevKind === "para" && (heading || quote || bullet || ordered)) {
        // Pandoc needs a blank line before these; here the line continues the paragraph.
        if (ordered) neutralize(startOff + (/^\d+/.exec(t.trimStart())?.[0].length ?? 0));
        else neutralize(startOff);
        continue;
      }
      if (prevKind === "list" && (heading || quote)) {
        neutralize(startOff);
        continue;
      }
      if (heading) prevKind = "heading";
      else if (quote) prevKind = "quote";
      else if (bullet || ordered) prevKind = "list";
      else if (prevKind === "blank" || prevKind === "heading") prevKind = "para";
    }
  }

  // Inline masking: spans, attribute blocks after links, sup/sub and unsupported Pandoc inline syntax.
  interface Opener {
    pos: number;
    kind: "bracket" | "sup" | "sub";
    image: boolean;
  }
  let stack: Opener[] = [];
  const spans: { open: number; close: number; attrs: AttrBlock; kind: "span" }[] = [];
  const mask = (a: number, b: number, ch: string) => {
    if (b <= a) return;
    out[a] = ch;
    for (let i = a + 1; i < b; i++) if (out[i] !== "\n") out[i] = filler;
  };
  const text = work;
  let i = 0;
  let pEnd = paragraphEnd(text, 0);
  const isCodeAt = (off: number) => codeLine[lineOf(off)] === true;
  const dollarsLeft = (from: number) => {
    // Pandoc tex_math_dollars: opening "$" is followed by a non-space, closing "$" is preceded by a
    // non-space and not followed by a digit.
    if (/\s/.test(text[from + 1] ?? " ")) return -1;
    for (let j = from + 1; j < pEnd; j++) {
      if (text[j] === "\\") {
        j++;
        continue;
      }
      if (text[j] === "$" && !/\s/.test(text[j - 1] ?? " ") && !/\d/.test(text[j + 1] ?? ""))
        return j;
    }
    return -1;
  };
  while (i < text.length) {
    if (i > pEnd) pEnd = paragraphEnd(text, i);
    if (text[i] === "\n" && /^\n[ \t]*\n/.test(text.slice(i, i + 40)) && stack.length > 0)
      stack = [];
    if (isCodeAt(i)) {
      i++;
      continue;
    }
    const c = text[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "`") {
      // A code span is unsupported markup; skip its content so it is not scanned.
      let n = 0;
      while (text[i + n] === "`") n++;
      const close = text.indexOf("`".repeat(n), i + n);
      if (close >= 0 && close < pEnd) {
        i = close + n;
        continue;
      }
      i += n;
      continue;
    }
    if (c === "<" && /[A-Za-z/!?]/.test(text[i + 1] ?? "")) {
      const close = text.indexOf(">", i);
      if (close >= 0 && close < pEnd && !text.slice(i, close).includes("\n")) {
        i = close + 1;
        continue;
      }
    }
    if (c === "[") {
      stack.push({ pos: i, kind: "bracket", image: text[i - 1] === "!" && text[i - 2] !== "\\" });
      i++;
      continue;
    }
    if (c === "]") {
      let op: Opener | undefined;
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s]?.kind === "bracket") {
          op = stack[s];
          stack.length = s;
          break;
        }
      }
      const j = i + 1;
      if (text[j] === "{" && op) {
        const attrs = scanAttributes(text, j, pEnd);
        // A block that is not well formed stays literal text, with no finding (FWMD R-L1-14).
        if (attrs.closed && !attrs.wellFormed) {
          i++;
          continue;
        }
        if (attrs.closed) {
          const inTable = inTableAt(i);
          const open = alloc({ kind: "open", start: op.pos, end: op.pos + 1, inTable });
          const close = alloc({ kind: "close", start: i, end: attrs.end, attrs, inTable });
          out[op.pos] = open;
          mask(i, attrs.end, close);
          i = attrs.end;
          continue;
        }
        const lineEnd = lines[lineOf(j)]?.end ?? pEnd;
        findings.push({
          id: "fwmd.syntax.unclosed-mark",
          message: "An attribute block with no closing brace.",
          start: j,
          end: lineEnd,
          fix: `${text.slice(j, lineEnd).trimEnd()}}`,
        });
        i = j;
        continue;
      }
      if (text[j] === "(" && op) {
        const dEnd = destinationEnd(text, j, pEnd);
        if (dEnd > 0) {
          if (text[dEnd] === "{") {
            const attrs = scanAttributes(text, dEnd, pEnd);
            if (attrs.closed && attrs.wellFormed) {
              const ch = alloc({
                kind: "link",
                start: dEnd,
                end: attrs.end,
                attrs,
                inTable: inTableAt(i),
              });
              mask(dEnd, attrs.end, ch);
              i = attrs.end;
              continue;
            }
          }
          i = dEnd;
          continue;
        }
      }
      i++;
      continue;
    }
    if (c === "^") {
      if (text[i + 1] === "[") {
        findings.push({
          id: "fwmd.syntax.unsupported-markup",
          message: "An inline note has no counterpart.",
          start: i,
          end: i + 2,
          fix: "\\^[",
        });
        i += 2;
        continue;
      }
      let j = i + 1;
      while (j < pEnd && text[j] !== "^" && !/\s/.test(text[j] ?? "")) {
        if (text[j] === "\\") j++;
        j++;
      }
      if (text[j] === "^" && j > i + 1) {
        const o = alloc({ kind: "sup-open", start: i, end: i + 1, inTable: false });
        const cl = alloc({ kind: "sup-close", start: j, end: j + 1, inTable: false });
        out[i] = o;
        out[j] = cl;
        // The content between is scanned normally.
        i++;
        continue;
      }
      i++;
      continue;
    }
    if (c === "~") {
      if (text[i + 1] === "~") {
        const close = text.indexOf("~~", i + 2);
        if (close >= 0 && close < pEnd) {
          const raw = text.slice(i, close + 2);
          findings.push({
            id: "fwmd.syntax.unsupported-markup",
            message: "Strikeout has no counterpart.",
            start: i,
            end: close + 2,
            fix: raw.replace(/~/g, "\\~"),
          });
          i = close + 2;
          continue;
        }
        if (/\s/.test(text[i + 2] ?? " ")) {
          findings.push({
            id: "fwmd.syntax.unsupported-markup",
            message: "An empty subscript has no counterpart.",
            start: i,
            end: i + 2,
            fix: "\\~\\~",
          });
        }
        i += 2;
        continue;
      }
      let j = i + 1;
      while (j < pEnd && text[j] !== "~" && !/\s/.test(text[j] ?? "")) {
        if (text[j] === "\\") j++;
        j++;
      }
      if (text[j] === "~" && text[j + 1] !== "~" && j > i + 1) {
        const o = alloc({ kind: "sub-open", start: i, end: i + 1, inTable: false });
        const cl = alloc({ kind: "sub-close", start: j, end: j + 1, inTable: false });
        out[i] = o;
        out[j] = cl;
        i++;
        continue;
      }
      i++;
      continue;
    }
    if (c === "$") {
      const j = dollarsLeft(i);
      if (j > 0) {
        findings.push({
          id: "fwmd.syntax.unsupported-markup",
          message: "Math has no counterpart.",
          start: i,
          end: j + 1,
          fix: text.slice(i, j + 1).replace(/\$/g, "\\$"),
        });
        i = j + 1;
        continue;
      }
      i++;
      continue;
    }
    if (
      c === "@" &&
      /[A-Za-z_]/.test(text[i + 1] ?? "") &&
      !/[\p{L}\p{N}]/u.test(text[i - 1] ?? " ")
    ) {
      findings.push({
        id: "fwmd.syntax.unsupported-markup",
        message: "A citation has no counterpart.",
        start: i,
        end: i + 1,
        fix: "\\@",
      });
      i++;
      continue;
    }
    i++;
  }
  void spans;

  // Table lines are parsed by hand; blank them for micromark but keep `masked` for the cell text.
  const masked = out.join("");
  return { masked, work, tokens, literals, divs, tables, findings, filler };
}

export { blankKeepNewlines };
