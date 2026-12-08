import type { Unit } from "./offset-map.ts";

/** Literal units for raw[a, b): one per code point (1 or 2 UTF-16 units), raw offsets exact. */
export function literalUnits(raw: string, a: number, b: number): Unit[] {
  const out: Unit[] = [];
  let i = a;
  while (i < b) {
    const cp = raw.codePointAt(i) as number;
    const n = cp > 0xffff && i + 2 <= b ? 2 : 1;
    out.push({ text: raw.slice(i, i + n), raw: i, rawLength: n });
    i += n;
  }
  return out;
}

const isWs = (u: Unit) => u.text.length === 1 && /\s/.test(u.text) && u.text !== "\n";

/**
 * Line cleanup for comments and docstrings: drops leading and trailing blanks on each line and blank
 * lines at both ends. Dropped units are markup: they still count in raw offsets. Interior blank
 * lines stay as "\n" so paragraph breaks survive.
 */
export function trimLines(units: readonly Unit[]): Unit[] {
  const lines: Unit[][] = [[]];
  const newlines: Unit[] = [];
  for (const u of units) {
    if (u.text === "\n") {
      newlines.push(u);
      lines.push([]);
    } else (lines[lines.length - 1] as Unit[]).push(u);
  }
  const trimmed = lines.map((l) => {
    let a = 0;
    let b = l.length;
    while (a < b && isWs(l[a] as Unit)) a++;
    while (b > a && isWs(l[b - 1] as Unit)) b--;
    return l.slice(a, b);
  });
  let first = 0;
  let last = trimmed.length - 1;
  while (first <= last && (trimmed[first] as Unit[]).length === 0) first++;
  while (last >= first && (trimmed[last] as Unit[]).length === 0) last--;
  const out: Unit[] = [];
  for (let k = first; k <= last; k++) {
    if (k > first) out.push(newlines[k - 1] as Unit);
    out.push(...(trimmed[k] as Unit[]));
  }
  return out;
}

/** Drops the literal units of every match of `re`; a replacement turns a match into one decoded unit. */
function rewrite(
  units: readonly Unit[],
  re: RegExp,
  replace?: (m: RegExpMatchArray) => string | undefined,
): Unit[] {
  const starts: number[] = [];
  let joined = "";
  for (const u of units) {
    starts.push(joined.length);
    joined += u.text;
  }
  const out: Unit[] = [];
  let k = 0; // next unit
  const unitAt = (charIndex: number) => {
    let lo = k;
    let hi = units.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((starts[mid] as number) < charIndex) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  for (const m of joined.matchAll(re)) {
    const from = unitAt(m.index);
    const to = unitAt(m.index + m[0].length);
    out.push(...units.slice(k, from));
    const text = replace?.(m);
    if (text !== undefined) {
      const first = units[from] as Unit;
      const last = units[to - 1] as Unit;
      out.push({ text, raw: first.raw, rawLength: last.raw + last.rawLength - first.raw });
    }
    k = to;
  }
  out.push(...units.slice(k));
  return out;
}

/** Tags C# documentation comments define; anything else (`List<string>`) is text. */
const XML_DOC_TAGS =
  "summary|remarks|returns|param|paramref|typeparam|typeparamref|see|seealso|c|code|para|list|listheader|item|term|description|value|example|exception|inheritdoc|include|permission|b|i|u|br";

const ENT: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** Drops `<tag ...>` and decodes the five XML entities in literal units (C# `///` documentation). */
export function stripXmlDoc(units: readonly Unit[]): Unit[] {
  return rewrite(
    units,
    new RegExp(`<\\/?(?:${XML_DOC_TAGS})\\b[^<>\\n]*>|&(lt|gt|amp|quot|apos);`, "g"),
    (m) => (m[1] ? ENT[m[1]] : undefined),
  );
}

/** Drops inner `/*` and `*\/` of a nested block comment (Rust) so they do not read as text. */
export function stripNestedMarkers(units: readonly Unit[]): Unit[] {
  return rewrite(units, /\/\*|\*\//g);
}

const HTML_ELEMENTS =
  "a|abbr|article|aside|b|blockquote|body|br|button|caption|center|code|dd|del|div|dl|dt|em|figure|font|footer|form|h[1-6]|head|header|hr|html|i|iframe|img|input|ins|kbd|label|li|link|main|mark|meta|nav|ol|p|pre|samp|script|section|small|span|strong|style|sub|sup|svg|table|tbody|td|textarea|th|thead|title|tr|u|ul";
// Well-formed known elements only (attributes are name=value pairs), so `Vector<int>`, `a<b and c>d`
// and "the <select> element" stay text.
const HTML_TAG = new RegExp(
  `</?(?:${HTML_ELEMENTS})(?:\\s+[\\w:-]+=(?:"[^"]*"|'[^']*'|[^\\s<>"']+))*\\s*/?>`,
  "gi",
);

/**
 * Markup inside a string literal: tags (with their attributes) are dropped so the text between them
 * is what gets checked ("<div class='x'>Hello world</div>" gives "Hello world"). Dropped units still
 * count in raw offsets.
 */
export function stripHtmlTags(units: readonly Unit[]): Unit[] {
  return rewrite(units, HTML_TAG);
}
