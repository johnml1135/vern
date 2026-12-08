import { visit } from "jsonc-parser";
import { spanFromUnits, type Unit } from "./offset-map.ts";
import type { Extractor, Span } from "./types.ts";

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

/** JSON and JSONC: one span per string value (never keys), no language. */
export const jsonExtractor: Extractor = {
  id: "json",
  kinds: ["json", "jsonc"],
  extract(raw) {
    const spans: Span[] = [];
    visit(
      raw,
      {
        onLiteralValue(value, offset, length) {
          if (typeof value !== "string") return;
          const end = offset + length;
          // An unterminated string has no closing quote.
          const closed = length >= 2 && raw[end - 1] === '"';
          const units = jsonStringUnits(raw, offset + 1, closed ? end - 1 : end);
          if (units.every((u) => /^\s$/.test(u.text))) return;
          spans.push(spanFromUnits(units));
        },
      },
      { allowTrailingComma: true },
    );
    return { spans, diagnostics: [] };
  },
};
