import { printParseErrorCode, visit } from "jsonc-parser";
import { spanFromUnits, type Unit } from "./offset-map.ts";
import type { Diagnostic, Extractor, Span } from "./types.ts";

const SIMPLE: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** Decodes the inside of a JSON string literal; `\uXXXX` pairs become one unit so ranges keep both halves. */
export function jsonStringUnits(raw: string, start: number, end: number): Unit[] {
  const out: Unit[] = [];
  let i = start;
  const hex4 = (at: number): number | undefined =>
    /^[0-9a-fA-F]{4}$/.test(raw.slice(at, at + 4))
      ? Number.parseInt(raw.slice(at, at + 4), 16)
      : undefined;
  while (i < end) {
    const c = raw[i] as string;
    if (c !== "\\" || i + 1 >= end) {
      out.push({ text: c, raw: i, rawLength: 1 });
      i++;
      continue;
    }
    const n = raw[i + 1] as string;
    if (n === "u") {
      const cu = i + 6 <= end ? hex4(i + 2) : undefined;
      if (cu === undefined) {
        out.push({ text: "u", raw: i, rawLength: 2 }); // malformed: tolerate as the plain letter
        i += 2;
        continue;
      }
      const lo =
        isHigh(cu) && raw[i + 6] === "\\" && raw[i + 7] === "u" && i + 12 <= end
          ? hex4(i + 8)
          : undefined;
      if (lo !== undefined && isLow(lo)) {
        out.push({ text: String.fromCharCode(cu, lo), raw: i, rawLength: 12 });
        i += 12;
      } else {
        out.push({ text: String.fromCharCode(cu), raw: i, rawLength: 6 });
        i += 6;
      }
      continue;
    }
    out.push({ text: SIMPLE[n] ?? n, raw: i, rawLength: 2 });
    i += 2;
  }
  return out;
}

/**
 * Raw line breaks are not legal inside a JSON string, but a half-edited file has them. The string is read
 * on to its closing quote, a warning marks each break, and the parser sees a same-length copy with the
 * breaks blanked so offsets hold.
 */
function blankRawNewlines(
  raw: string,
  diagnostics: Diagnostic[],
): { safe: string; cuts: number[] } {
  const cuts: number[] = []; // where a new top-level value starts after a string ended at a line break
  const out: string[] = [];
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i] as string;
    out.push(c);
    if (inString) {
      if (c === "\\") {
        if (i + 1 < raw.length) out.push(raw[++i] as string);
      } else if (c === '"') {
        inString = false;
      } else if (c === "\n" || c === "\r") {
        const len = c === "\r" && raw[i + 1] === "\n" ? 2 : 1;
        diagnostics.push({
          severity: "warning",
          code: "json.raw-newline",
          raw: [i, i + len],
          message:
            "A raw line break inside a string is not valid JSON; the string was read through it.",
        });
        out.pop();
        let j = i + len;
        while (j < raw.length && /[ \t\r\n]/.test(raw[j] as string)) j++;
        if (raw[j] === "{" || raw[j] === "[") {
          // The next line starts a new value: the string ends here (JSON Lines with a broken line).
          out.push('"');
          for (let k = 1; k < len; k++) out.push(" ");
          cuts.push(j);
          inString = false;
        } else {
          for (let k = 0; k < len; k++) out.push(" ");
        }
        i += len - 1;
      }
    } else if (c === '"') {
      inString = true;
    } else if (c === "/" && raw[i + 1] === "/") {
      while (i + 1 < raw.length && raw[i + 1] !== "\n" && raw[i + 1] !== "\r")
        out.push(raw[++i] as string);
    } else if (c === "/" && raw[i + 1] === "*") {
      const k = raw.indexOf("*/", i + 2);
      const to = k < 0 ? raw.length : k + 2;
      while (i + 1 < to) out.push(raw[++i] as string);
    }
  }
  return { safe: out.join(""), cuts };
}

/**
 * JSON and JSONC: one span per string value (never keys), no language. Reads JSON Lines and any other
 * run of top-level values. Syntax errors are `json.syntax` errors; strings before them are kept.
 */
export const jsonExtractor: Extractor = {
  id: "json",
  kinds: ["json", "jsonc"],
  extract(raw) {
    const spans: Span[] = [];
    const diagnostics: Diagnostic[] = [];
    const { safe, cuts } = blankRawNewlines(raw, diagnostics);
    const bounds = [0, ...cuts, raw.length];
    for (let seg = 0; seg + 1 < bounds.length; seg++) {
      let base = bounds[seg] as number;
      const stop = bounds[seg + 1] as number;
      for (;;) {
        let next: number | undefined; // start of the next top-level value
        const from = base;
        visit(
          safe.slice(from, stop),
          {
            onLiteralValue(value, offset, length) {
              if (typeof value !== "string") return;
              const start = from + offset;
              const end = start + length;
              // An unterminated string has no closing quote.
              const closed = length >= 2 && safe[end - 1] === '"';
              const units = jsonStringUnits(raw, start + 1, closed ? end - 1 : end);
              if (units.every((u) => /^\s$/.test(u.text))) return;
              spans.push(spanFromUnits(units));
            },
            onError(error, offset, length) {
              const code = printParseErrorCode(error); // ParseErrorCode is a const enum: not importable here
              if (code === "EndOfFileExpected" && next === undefined) {
                next = from + offset;
                return;
              }
              const at = Math.min(from + offset, raw.length);
              diagnostics.push({
                severity: "error",
                code: "json.syntax",
                raw: [at, Math.min(at + length, raw.length)],
                message: code,
              });
            },
          },
          { allowTrailingComma: true },
        );
        if (next === undefined || next <= base) break;
        base = next;
      }
    }
    diagnostics.sort((a, b) => a.raw[0] - b.raw[0]);
    return { spans, diagnostics };
  },
};
