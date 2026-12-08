import { literalUnits, trimLines } from "./code-units.ts";
import type { Unit } from "./offset-map.ts";

/** What an escape at a position means: decoded text, or undefined for skipped syntax. */
type Esc = { len: number; text?: string } | undefined;
type EscFn = (raw: string, i: number, end: number) => Esc;

const SIMPLE_C: Record<string, string> = {
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
  v: "\v",
  a: "\x07",
  "0": "\0",
};

function hex(raw: string, at: number, count: number, end: number): number | undefined {
  if (at + count > end) return undefined;
  const h = raw.slice(at, at + count);
  return /^[0-9a-fA-F]+$/.test(h) ? Number.parseInt(h, 16) : undefined;
}

const cp = (n: number) => (n <= 0x10ffff ? String.fromCodePoint(n) : "�");
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

function lineContinuation(raw: string, i: number): Esc {
  if (raw[i + 1] === "\r" && raw[i + 2] === "\n") return { len: 3 };
  if (raw[i + 1] === "\n" || raw[i + 1] === "\r") return { len: 2 };
  return undefined;
}

/** JavaScript, TypeScript and template literals. */
const jsEscape: EscFn = (raw, i, end) => {
  if (i + 1 >= end) return undefined;
  const lc = lineContinuation(raw, i);
  if (lc) return lc;
  const n = raw[i + 1] as string;
  if (n === "x") {
    const v = hex(raw, i + 2, 2, end);
    return v === undefined ? { len: 2, text: "x" } : { len: 4, text: String.fromCharCode(v) };
  }
  if (n === "u") {
    if (raw[i + 2] === "{") {
      const close = raw.indexOf("}", i + 3);
      const v = close > 0 && close < end ? hex(raw, i + 3, close - i - 3, end) : undefined;
      return v === undefined ? { len: 2, text: "u" } : { len: close - i + 1, text: cp(v) };
    }
    const v = hex(raw, i + 2, 4, end);
    if (v === undefined) return { len: 2, text: "u" };
    if (isHigh(v) && raw[i + 6] === "\\" && raw[i + 7] === "u") {
      const lo = hex(raw, i + 8, 4, end);
      if (lo !== undefined && isLow(lo)) return { len: 12, text: String.fromCharCode(v, lo) };
    }
    return { len: 6, text: String.fromCharCode(v) };
  }
  if (n === "0" && !/[0-9]/.test(raw[i + 2] ?? "")) return { len: 2, text: "\0" };
  const simple = n !== "0" && n !== "a" ? SIMPLE_C[n] : undefined;
  const ch = String.fromCodePoint(raw.codePointAt(i + 1) as number);
  return { len: 1 + ch.length, text: simple ?? ch };
};

/** Python escapes (non-raw): octal, \x, \u, \U, \N{name} (skipped: the name is not the character). */
const pyEscape: EscFn = (raw, i, end) => {
  if (i + 1 >= end) return undefined;
  const lc = lineContinuation(raw, i);
  if (lc) return lc;
  const n = raw[i + 1] as string;
  const octal = /^[0-7]{1,3}/.exec(raw.slice(i + 1, Math.min(end, i + 4)));
  if (octal)
    return { len: 1 + octal[0].length, text: String.fromCharCode(Number.parseInt(octal[0], 8)) };
  if (n === "x" || n === "u" || n === "U") {
    const digits = n === "x" ? 2 : n === "u" ? 4 : 8;
    const v = hex(raw, i + 2, digits, end);
    return v === undefined ? undefined : { len: 2 + digits, text: cp(v) };
  }
  if (n === "N" && raw[i + 2] === "{") {
    const close = raw.indexOf("}", i + 3);
    if (close > 0 && close < end) return { len: close - i + 1 };
    return undefined;
  }
  const simple: Record<string, string> = {
    n: "\n",
    t: "\t",
    r: "\r",
    b: "\b",
    f: "\f",
    v: "\v",
    a: "\x07",
  };
  const s = simple[n];
  if (s !== undefined) return { len: 2, text: s };
  if (n === "\\" || n === "'" || n === '"') return { len: 2, text: n };
  return undefined; // unknown escape: Python keeps the backslash, so both characters stay literal
};

/** C# regular and interpolated strings. */
const csEscape: EscFn = (raw, i, end) => {
  if (i + 1 >= end) return undefined;
  const n = raw[i + 1] as string;
  if (n === "u" || n === "U") {
    const digits = n === "u" ? 4 : 8;
    const v = hex(raw, i + 2, digits, end);
    return v === undefined ? undefined : { len: 2 + digits, text: cp(v) };
  }
  if (n === "x") {
    const m = /^[0-9a-fA-F]{1,4}/.exec(raw.slice(i + 2, Math.min(end, i + 6)));
    return m
      ? { len: 2 + m[0].length, text: String.fromCharCode(Number.parseInt(m[0], 16)) }
      : undefined;
  }
  const s = SIMPLE_C[n];
  if (s !== undefined) return { len: 2, text: s };
  if (n === "\\" || n === "'" || n === '"') return { len: 2, text: n };
  return undefined;
};

/** Rust strings. */
const rustEscape: EscFn = (raw, i, end) => {
  if (i + 1 >= end) return undefined;
  const n = raw[i + 1] as string;
  if (n === "\n" || n === "\r") {
    let j = i + 1;
    while (j < end && /\s/.test(raw[j] as string)) j++;
    return { len: j - i };
  }
  if (n === "x") {
    const v = hex(raw, i + 2, 2, end);
    return v === undefined ? undefined : { len: 4, text: String.fromCharCode(v) };
  }
  if (n === "u" && raw[i + 2] === "{") {
    const close = raw.indexOf("}", i + 3);
    if (close < 0 || close >= end) return undefined;
    const v = Number.parseInt(raw.slice(i + 3, close).replace(/_/g, ""), 16);
    return Number.isNaN(v) ? undefined : { len: close - i + 1, text: cp(v) };
  }
  const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0" };
  const s = simple[n];
  if (s !== undefined) return { len: 2, text: s };
  if (n === "\\" || n === "'" || n === '"') return { len: 2, text: n };
  return undefined;
};

export type StringKind = "js" | "py" | "cs" | "rust";

export interface StringNode {
  start: number;
  end: number;
  /** Ranges of interpolation or substitution children, skipped as markup. */
  skips: readonly (readonly [number, number])[];
  /** A Python docstring or other string whose lines are cleaned like a comment. */
  docstring?: boolean;
}

interface Scan {
  bodyStart: number;
  bodyEnd: number;
  esc: EscFn | undefined;
  /** `{{` and `}}` stand for one brace. */
  doubleBraces: boolean;
  /** `""` stands for one quote (C# verbatim). */
  doubleQuote: boolean;
  /** Reflow lines like a comment (C# raw strings). */
  reflow: boolean;
  /** The closing quote is present. */
  terminated: boolean;
}

/** Reads the literal's prefix and quotes; undefined means "not prose-bearing" (byte strings). */
function scanOf(raw: string, n: StringNode, kind: StringKind): Scan | undefined {
  const text = raw.slice(n.start, n.end);
  const base = {
    esc: undefined,
    doubleBraces: false,
    doubleQuote: false,
    reflow: false,
    terminated: true,
  };
  if (kind === "js") {
    const q = text[0] as string;
    const closed = text.length >= 2 && text.endsWith(q);
    return {
      ...base,
      bodyStart: n.start + 1,
      bodyEnd: closed ? n.end - 1 : n.end,
      esc: jsEscape,
      terminated: closed,
    };
  }
  if (kind === "py") {
    const m = /^([rRbBuUfFtT]{0,2})('''|"""|'|")/.exec(text);
    if (!m) return undefined;
    const prefix = (m[1] as string).toLowerCase();
    if (prefix.includes("b")) return undefined;
    const q = (m[2] as string).length;
    const closed = text.endsWith(m[2] as string) && text.length >= m[0].length + q;
    return {
      ...base,
      bodyStart: n.start + m[0].length,
      bodyEnd: closed ? n.end - q : n.end,
      terminated: closed,
      esc: prefix.includes("r") ? undefined : pyEscape,
      doubleBraces: prefix.includes("f") || prefix.includes("t"),
    };
  }
  if (kind === "cs") {
    const m = /^([$@]*)("{1,})/.exec(text);
    if (!m) return undefined;
    const dollars = (m[1] as string).includes("$");
    const verbatim = (m[1] as string).includes("@");
    const quotes = (m[2] as string).length;
    if (quotes >= 3) {
      // Raw string: no escapes; the closing run is as long as the opening one.
      const closed = text.length >= m[0].length + quotes && text.endsWith('"'.repeat(quotes));
      return {
        ...base,
        bodyStart: n.start + m[0].length,
        bodyEnd: closed ? n.end - quotes : n.end,
        reflow: true,
        terminated: closed,
      };
    }
    if (quotes === 2 && !dollars && !verbatim && text === '""') {
      return { ...base, bodyStart: n.end, bodyEnd: n.end };
    }
    const closed = text.length > m[0].length && text.endsWith('"');
    return {
      ...base,
      bodyStart: n.start + m[0].length,
      bodyEnd: closed ? n.end - 1 : n.end,
      terminated: closed,
      esc: verbatim ? undefined : csEscape,
      doubleBraces: dollars,
      doubleQuote: verbatim,
    };
  }
  // rust
  const m = /^(b|c|)(r?)(#*)"/.exec(text);
  if (!m || m[1] === "b") return undefined;
  const hashes = (m[3] as string).length;
  const closer = `"${"#".repeat(hashes)}`;
  const closed = text.length >= m[0].length + closer.length && text.endsWith(closer);
  return {
    ...base,
    bodyStart: n.start + m[0].length,
    bodyEnd: closed ? n.end - closer.length : n.end,
    esc: m[2] ? undefined : rustEscape,
    terminated: closed,
  };
}

/**
 * Decodes one string literal to units; quotes, prefixes, interpolations and escapes that decode to
 * nothing are markup. Returns undefined for literals that carry no text (Python bytes, Rust b"").
 */
export function stringUnits(
  raw: string,
  n: StringNode,
  kind: StringKind,
): { units: Unit[]; terminated: boolean } | undefined {
  const s = scanOf(raw, n, kind);
  if (!s) return undefined;
  const skips = [...n.skips].sort((a, b) => a[0] - b[0]);
  const out: Unit[] = [];
  let i = s.bodyStart;
  let sk = 0;
  while (i < s.bodyEnd) {
    while (sk < skips.length && (skips[sk] as readonly [number, number])[1] <= i) sk++;
    const skip = skips[sk];
    if (skip && skip[0] <= i) {
      i = skip[1];
      continue;
    }
    const c = raw[i] as string;
    if (s.doubleBraces && (c === "{" || c === "}") && raw[i + 1] === c && i + 2 <= s.bodyEnd) {
      out.push({ text: c, raw: i, rawLength: 2 });
      i += 2;
      continue;
    }
    if (s.doubleQuote && c === '"' && raw[i + 1] === '"') {
      out.push({ text: '"', raw: i, rawLength: 2 });
      i += 2;
      continue;
    }
    if (c === "\\" && s.esc) {
      const e = s.esc(raw, i, s.bodyEnd);
      if (e) {
        if (e.text !== undefined) out.push({ text: e.text, raw: i, rawLength: e.len });
        i += e.len;
        continue;
      }
    }
    if (c === "\r" && raw[i + 1] === "\n" && i + 2 <= s.bodyEnd) {
      // One line break convention with comments: CRLF decodes to "\n".
      out.push({ text: "\n", raw: i, rawLength: 2 });
      i += 2;
      continue;
    }
    const step = (raw.codePointAt(i) as number) > 0xffff && i + 2 <= s.bodyEnd ? 2 : 1;
    out.push(...literalUnits(raw, i, i + step));
    i += step;
  }
  return { units: n.docstring || s.reflow ? trimLines(out) : out, terminated: s.terminated };
}
