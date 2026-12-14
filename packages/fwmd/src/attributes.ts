// The attribute block grammar of fwmd (spec "Attributes") and the property catalog.

export interface AttrItem {
  kind: "class" | "pair" | "bare" | "hash";
  /** Class name without the dot, or the key. */
  name: string;
  value?: string;
  quoted?: boolean;
  /** Offsets in the scanned text, end exclusive. */
  start: number;
  end: number;
}

export interface AttrBlock {
  /** Offset of "{". */
  start: number;
  /** Offset after "}" (or the end of the scanned stretch when unclosed). */
  end: number;
  closed: boolean;
  /**
   * Whether every item is `#id`, `.class` or `key=value` with a non-empty value (FWMD R-L1-14); a block that is not
   * stays literal text.
   */
  wellFormed: boolean;
  items: AttrItem[];
}

const NAMED_REFS: Record<string, string> = {
  quot: '"',
  amp: "&",
  lt: "<",
  gt: ">",
  apos: "'",
  nbsp: " ",
};

/** Decodes character references in an attribute value, as Pandoc does. */
export function decodeRefs(s: string): string {
  return s.replace(/&(?:#[xX]([0-9a-fA-F]+)|#([0-9]+)|([A-Za-z]+));/g, (m, h, d, n) => {
    if (n !== undefined) return NAMED_REFS[n as string] ?? m;
    const code =
      h !== undefined ? Number.parseInt(h as string, 16) : Number.parseInt(d as string, 10);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "�";
    return String.fromCodePoint(code);
  });
}

function itemsWellFormed(items: AttrItem[]): boolean {
  return items.every((it) => {
    if (it.kind === "bare") return false;
    if (it.kind === "pair") return it.quoted === true || (it.value ?? "") !== "";
    if (it.kind === "class") return it.name !== "";
    return it.name.length > 1;
  });
}

/**
 * Scans an attribute block that starts at `text[pos] === "{"`. `limit` bounds the scan (the end of the
 * paragraph). The block may continue on the next line, which counts as a space.
 */
export function scanAttributes(text: string, pos: number, limit: number): AttrBlock {
  const items: AttrItem[] = [];
  let i = pos + 1;
  const isSpace = (c: string | undefined) => c === " " || c === "\n" || c === "\t";
  while (i < limit) {
    while (i < limit && isSpace(text[i])) i++;
    if (i >= limit) break;
    if (text[i] === "}") {
      return { start: pos, end: i + 1, closed: true, wellFormed: itemsWellFormed(items), items };
    }
    const start = i;
    const c = text[i];
    if (c === ".") {
      i++;
      while (i < limit && /[A-Za-z0-9_-]/.test(text[i] ?? "")) i++;
      items.push({ kind: "class", name: text.slice(start + 1, i), start, end: i });
      continue;
    }
    if (c === "#") {
      i++;
      while (i < limit && !isSpace(text[i]) && text[i] !== "}") i++;
      items.push({ kind: "hash", name: text.slice(start, i), start, end: i });
      continue;
    }
    // key, bare word, or key=value
    while (i < limit && /[A-Za-z0-9_-]/.test(text[i] ?? "")) i++;
    const key = text.slice(start, i);
    if (text[i] === "=" && key !== "") {
      i++;
      const vStart = i;
      const q = text[i];
      let value: string;
      let quoted = false;
      if (q === '"') {
        quoted = true;
        i++;
        let v = "";
        while (i < limit && text[i] !== '"') {
          if (text[i] === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\")) {
            v += text[i + 1];
            i += 2;
          } else v += text[i++];
        }
        if (text[i] === '"') i++;
        value = decodeRefs(v);
      } else if (q === "'") {
        quoted = true;
        i++;
        const e = text.indexOf("'", i);
        const stop = e < 0 || e >= limit ? limit : e;
        value = decodeRefs(text.slice(i, stop));
        i = e < 0 || e >= limit ? limit : e + 1;
      } else {
        while (i < limit && !isSpace(text[i]) && text[i] !== "}") i++;
        value = decodeRefs(text.slice(vStart, i));
      }
      items.push({ kind: "pair", name: key, value, quoted, start, end: i });
      continue;
    }
    if (key === "") i++; // a stray character: skip it as a bare item
    while (i < limit && !isSpace(text[i]) && text[i] !== "}") i++;
    items.push({ kind: "bare", name: text.slice(start, i), start, end: i });
  }
  return { start: pos, end: limit, closed: false, wellFormed: false, items };
}

export const CLASSES = [
  "v",
  "a",
  "name",
  "example",
  "broken",
  "empty",
  "nul",
  "surrogate",
  "nostyle",
] as const;
/** Classes a div may carry besides the paragraph attributes (Guide extension). */
export const DIV_CLASSES = ["interlinear"] as const;

const TOGGLE = ["on", "off", "invert"];
const ENUMS: Record<string, string[]> = {
  superscript: ["off", "super", "sub"],
  underline: ["none", "dotted", "dashed", "single", "double", "strikethrough", "squiggle"],
  align: ["leading", "left", "center", "right", "trailing", "justify"],
  spellcheck: ["normal", "donotcheck", "forcecheck"],
  editable: ["no", "yes", "semi"],
  lineHeightType: ["exact", "atLeast"],
};
const TOGGLES = ["italic", "bold"];
export const MEASURES = [
  "fontsize",
  "offset",
  "firstIndent",
  "leadingIndent",
  "trailingIndent",
  "spaceBefore",
  "spaceAfter",
  "tabDef",
  "MarginTop",
  "padLeading",
  "padTrailing",
  "padTop",
  "padBottom",
  "borderTop",
  "borderBottom",
  "borderLeading",
  "borderTrailing",
  "lineHeight",
];
const COLORS = ["forecolor", "backcolor", "undercolor", "paracolor", "borderColor"];
const WHOLE = [
  "rightToLeft",
  "directionDepth",
  "bulNumScheme",
  "bulNumStartAt",
  "keepWithNext",
  "keepTogether",
  "widowOrphan",
];
const STRINGS = ["fontFamily", "tabList", "tags", "fontVariations", "bulNumTxtBef", "bulNumTxtAft"];

/** Property keys that belong to a paragraph (they go on the div). */
export const PARAGRAPH_KEYS = new Set([
  "align",
  "firstIndent",
  "leadingIndent",
  "trailingIndent",
  "spaceBefore",
  "spaceAfter",
  "tabDef",
  "MarginTop",
  "padLeading",
  "padTrailing",
  "padTop",
  "padBottom",
  "borderTop",
  "borderBottom",
  "borderLeading",
  "borderTrailing",
  "borderColor",
  "paracolor",
  "lineHeight",
  "lineHeightUnit",
  "lineHeightType",
  "rightToLeft",
  "directionDepth",
  "bulNumScheme",
  "bulNumStartAt",
  "bulNumTxtBef",
  "bulNumTxtAft",
  "keepWithNext",
  "keepTogether",
  "widowOrphan",
  "tabList",
]);

/** Named keys that fwmd reads and the property key they map to; `marginTop` is read for `MarginTop`. */
const ALIASES: Record<string, string> = { marginTop: "MarginTop" };

const KNOWN_NUMBERS = new Set<number>([
  ...Array.from({ length: 60 }, (_, i) => i + 1),
  ...Array.from({ length: 45 }, (_, i) => i + 128),
]);

export type KeyCheck =
  | { ok: true; key: string; value: string; unknownNumber?: boolean }
  | { ok: false; reason: "unknown" | "malformed" };

/** Validates one `key=value` pair and normalises its spelling (p6 to fontsize, marginTop to MarginTop). */
export function checkPair(name: string, value: string): KeyCheck {
  const key = ALIASES[name] ?? name;
  if (TOGGLES.includes(key))
    return TOGGLE.includes(value) ? { ok: true, key, value } : bad("malformed");
  const en = ENUMS[key];
  if (en) return en.includes(value) ? { ok: true, key, value } : bad("malformed");
  if (MEASURES.includes(key) || WHOLE.includes(key)) {
    return /^-?\d+$/.test(value) ? { ok: true, key, value } : bad("malformed");
  }
  if (key.endsWith("Unit") && (MEASURES.includes(key.slice(0, -4)) || key === "lineHeightUnit")) {
    return value === "rel" ? { ok: true, key, value } : bad("malformed");
  }
  if (COLORS.includes(key)) {
    const ok =
      /^#[0-9a-fA-F]{6}$/.test(value) ||
      [
        "transparent",
        "black",
        "red",
        "green",
        "yellow",
        "blue",
        "magenta",
        "cyan",
        "white",
      ].includes(value);
    return ok ? { ok: true, key, value } : bad("malformed");
  }
  if (STRINGS.includes(key)) return { ok: true, key, value };
  if (
    key === "lang" ||
    key === "dir" ||
    key === "custom-style" ||
    key === "guid" ||
    key === "tool" ||
    key === "url" ||
    key === "x"
  ) {
    return { ok: true, key, value };
  }
  let m = /^p(\d+)$/.exec(key);
  if (m) {
    const n = Number.parseInt(m[1] ?? "0", 10);
    const pm = /^(-?\d+):(default|mpt|rel|enum|ninch|\d+)$/.exec(value);
    if (!pm) return bad("malformed");
    if (n === 6 && pm[2] === "rel") return { ok: true, key: "fontsize", value: pm[1] ?? "" };
    return { ok: true, key, value, unknownNumber: !(KNOWN_NUMBERS.has(n) || n >= 1000) };
  }
  m = /^s(\d+)(x?)$/.exec(key);
  if (m) {
    if (m[2] === "x" && !/^([0-9A-F]{4})*$/.test(value)) return bad("malformed");
    return { ok: true, key, value };
  }
  return bad("unknown");
}

function bad(reason: "unknown" | "malformed"): KeyCheck {
  return { ok: false, reason };
}

/** True when a bare value needs no quotes. */
export function isBare(value: string): boolean {
  return /^[A-Za-z0-9_.:#/-]+$/.test(value);
}
