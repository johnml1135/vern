import { decodeNamedCharacterReference } from "decode-named-character-reference";
import type { Nodes, PhrasingContent, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import { fwmdFrontMatter } from "./fwmd-file.ts";
import { bomLength, OffsetMapBuilder, spanFromUnits, type Unit } from "./offset-map.ts";
import type { Diagnostic, Extraction, Extractor, Span } from "./types.ts";

const TEXT = 0;
const BREAK = 1;
const LINK_END = 2;

const ASCII_PUNCT = /[!-/:-@[-`{-~]/;
const ENTITY = /^&(#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/;

function decodeEntity(body: string): string | false {
  if (body.startsWith("#")) {
    const code = /^#[xX]/.test(body)
      ? Number.parseInt(body.slice(2), 16)
      : Number.parseInt(body.slice(1), 10);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "�";
    return String.fromCodePoint(code);
  }
  return decodeNamedCharacterReference(body);
}

/** Code units of `codes[a, b)` as a string, without an argument list as long as the text. */
function decode(codes: Uint16Array, a: number, b: number): string {
  let out = "";
  for (let i = a; i < b; i += 8192)
    out += String.fromCharCode.apply(null, codes.subarray(i, Math.min(b, i + 8192)) as never);
  return out;
}

/**
 * The decoded units of one block, in arrays and not one object per character (#253): a unit is a literal UTF-16 unit or
 * an escape or character reference that decodes to one or two, with the raw offset and length it came from; `BREAK`
 * and `LINK_END` are markers with no text. A 56,000-line file is one block of millions of units.
 */
class Units {
  n = 0;
  raw = new Int32Array(0);
  /** At most 40: the longest character reference `alignText` reads. */
  rawLen = new Uint8Array(0);
  /** Decoded length (1 or 2); 0 for a marker. */
  len = new Uint8Array(0);
  kind = new Uint8Array(0);
  codes = new Uint16Array(0);
  nCodes = 0;

  /** Room for `units` more units (and as many code units). */
  reserve(units: number): void {
    if (this.n + units > this.kind.length) {
      const size = Math.max(this.n + units, this.kind.length * 2, 64);
      const grow = <T extends Int32Array | Uint8Array>(a: T): T => {
        const b = new (a.constructor as new (n: number) => T)(size);
        b.set(a);
        return b;
      };
      this.raw = grow(this.raw);
      this.rawLen = grow(this.rawLen);
      this.len = grow(this.len);
      this.kind = grow(this.kind);
    }
    if (this.nCodes + units * 2 > this.codes.length) {
      const c = new Uint16Array(Math.max(this.nCodes + units * 2, this.codes.length * 2, 64));
      c.set(this.codes.subarray(0, this.nCodes));
      this.codes = c;
    }
  }

  char(raw: number, rawLen: number, code: number): void {
    this.reserve(1);
    this.raw[this.n] = raw;
    this.rawLen[this.n] = rawLen;
    this.len[this.n] = 1;
    this.codes[this.nCodes++] = code;
    this.n++;
  }

  text(raw: number, rawLen: number, d: string): void {
    this.reserve(1);
    this.raw[this.n] = raw;
    this.rawLen[this.n] = rawLen;
    this.len[this.n] = d.length;
    for (let i = 0; i < d.length; i++) this.codes[this.nCodes++] = d.charCodeAt(i);
    this.n++;
  }

  mark(kind: typeof BREAK | typeof LINK_END): void {
    this.reserve(1);
    this.kind[this.n++] = kind;
  }
}

/**
 * Aligns a text node's raw source `src[start, end)` (whose first character is at file offset `base + start`) with its
 * decoded value. Backslash escapes and character references become one unit covering their whole raw spelling;
 * characters micromark dropped (indent after a line break, trailing spaces) are skipped.
 */
function alignText(
  src: string,
  start: number,
  end: number,
  base: number,
  value: string,
  out: Units,
): void {
  out.reserve(end - start);
  let i = start;
  let j = 0;
  while (i < end && j < value.length) {
    const c = src[i] as string;
    const next = i + 1 < end ? src[i + 1] : undefined;
    if (c === "\\" && next !== undefined && ASCII_PUNCT.test(next) && value[j] === next) {
      out.char(base + i, 2, next.charCodeAt(0));
      i += 2;
      j += 1;
      continue;
    }
    if (c === "&") {
      const m = ENTITY.exec(src.slice(i, Math.min(i + 40, end)));
      const d = m ? decodeEntity(m[1] as string) : false;
      if (m && d !== false && value.startsWith(d, j)) {
        out.text(base + i, m[0].length, d);
        i += m[0].length;
        j += d.length;
        continue;
      }
    }
    if (c === value[j]) {
      out.char(base + i, 1, value.charCodeAt(j));
      j++;
    } else if (value[j] === "\uFFFD") {
      // micromark turns NUL into U+FFFD; keep the pair aligned so the rest of the node survives.
      out.char(base + i, 1, 0xfffd);
      j++;
    }
    i++;
  }
}

/** Keeps offsets and line structure; blanks everything else. */
function blank(s: string): string {
  return s.replace(/[^\r\n]/g, " ");
}

const FRONT_MATTER = /^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

function mask(raw: string, fwmd: boolean): string {
  let out = raw;
  const fm = FRONT_MATTER.exec(out);
  if (fm) out = blank(fm[0]) + out.slice(fm[0].length);
  if (fwmd) out = out.replace(/^[ \t]*:::.*$/gm, blank);
  return out;
}

class Collector {
  readonly blocks: Units[] = [];
  readonly diagnostics: Diagnostic[] = [];
  private readonly src: string;
  private readonly base: number;
  private readonly fileLength: number;

  /** `src` is the part of the file this collector parses, which starts at file offset `base`. */
  constructor(src: string, base: number, fileLength: number) {
    this.src = src;
    this.base = base;
    this.fileLength = fileLength;
  }

  private inline(node: PhrasingContent, out: Units): void {
    switch (node.type) {
      case "text": {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined) {
          // Backstop: fromMarkdown always positions text, so no real input reaches this. A node without a
          // position cannot be mapped back; say so (over the whole file) rather than drop it.
          this.diagnostics.push({
            severity: "warning",
            code: "markdown.unpositioned-text",
            message: `Text skipped: the parser gave no position for "${node.value.slice(0, 40)}".`,
            raw: [0, this.fileLength],
          });
          return;
        }
        alignText(this.src, start, end, this.base, node.value, out);
        return;
      }
      case "emphasis":
      case "strong":
      case "delete":
        for (const c of node.children) this.inline(c, out);
        return;
      case "link":
      case "linkReference":
        for (const c of node.children) this.inline(c, out);
        out.mark(LINK_END);
        return;
      default:
        // Code, HTML, images, hard breaks: not prose, and words never join across them.
        out.mark(BREAK);
    }
  }

  walk(node: Nodes): void {
    switch (node.type) {
      case "paragraph":
      case "heading":
      case "tableCell": {
        const items = new Units();
        for (const c of node.children) this.inline(c, items);
        this.blocks.push(items);
        return;
      }
      case "code":
      case "html":
      case "definition":
      case "yaml":
        return;
      default:
        if ("children" in node) for (const c of node.children as Nodes[]) this.walk(c);
    }
  }
}

interface Lang {
  /** The front matter's `vernacular` and `analysis` tags: what `.v` and `.a` stand for. */
  vernacular?: string | undefined;
  analysis?: string | undefined;
}

type SpanLang = string | undefined;

const LANG_ATTR = /(?:^|\s)lang=(?:"([^"]*)"|'([^']*)'|([^\s}]+))/;

/** A `lang=` tag in an attribute group, as written; undefined when there is none. */
function langAttr(attrs: string): string | undefined {
  const m = LANG_ATTR.exec(attrs);
  return m ? ((m[1] ?? m[2] ?? m[3]) as string) : undefined;
}

/**
 * The language a bracketed span's attributes give: `lang=<tag>`, else `.v` / `.a` as the front matter's
 * `vernacular` / `analysis`. A `.v` or `.a` the front matter has no tag for names no language and says why
 * (FWMD R-L1-4); `ws=` is not FWMD and means nothing here.
 */
function attrLanguage(
  attrs: string,
  lang: Lang,
): { lang: SpanLang; missing?: "vernacular" | "analysis" } {
  const own = langAttr(attrs);
  if (own !== undefined) return { lang: own };
  if (/(?:^|\s)\.v(?=\s|$)/.test(attrs))
    return lang.vernacular ? { lang: lang.vernacular } : { lang: undefined, missing: "vernacular" };
  if (/(?:^|\s)\.a(?=\s|$)/.test(attrs))
    return lang.analysis ? { lang: lang.analysis } : { lang: undefined, missing: "analysis" };
  return { lang: undefined };
}

interface DivRegion {
  start: number;
  end: number;
  lang: string | undefined;
}

/**
 * The `:::` divs of an fwmd file with the language each gives its content (R-L1-1): its own `lang=`, else the
 * enclosing div's. A fence with attributes opens a div, a bare one closes the innermost; an unclosed div runs to
 * the end of the file.
 *
 * `raw` may be one block of the file: `base` is the file offset of its first character (regions are in file offsets), and
 * `open` the languages of the divs already open at its start, outermost first. `stack` is what is still open at its end.
 */
function divRegions(
  raw: string,
  lang: Lang,
  open: readonly SpanLang[] = [],
  base = 0,
): { regions: DivRegion[]; stack: SpanLang[] } {
  const out: DivRegion[] = [];
  const stack: DivRegion[] = open.map((l) => ({ start: -1, end: base + raw.length, lang: l }));
  out.push(...stack);
  for (const m of raw.matchAll(/^[ \t]*:{3,}[ \t]*(.*?)[ \t]*$/gm)) {
    const rest = m[1] as string;
    const at = base + m.index;
    if (rest === "") {
      const top = stack.pop();
      if (top) top.end = at;
      continue;
    }
    const attrs = rest.startsWith("{") ? rest.replace(/^\{|\}$/g, "") : rest;
    const own =
      langAttr(attrs) ??
      (/(?:^|\s)\.v(?=\s|$)/.test(attrs) ? lang.vernacular : undefined) ??
      (/(?:^|\s)\.a(?=\s|$)/.test(attrs) ? lang.analysis : undefined);
    const region = {
      start: at + m[0].length,
      end: base + raw.length,
      lang: own ?? stack.at(-1)?.lang,
    };
    stack.push(region);
    out.push(region);
  }
  return { regions: out, stack: stack.map((r) => r.lang) };
}

/** The language of each unit, as an index into `table`; which `[..]{..}` group it is in; and which markup units are dropped. */
interface Marked {
  removed: Uint8Array;
  langOf: Uint16Array;
  table: SpanLang[];
  groups: Int32Array;
}

/** Applies fwmd bracketed spans `[x]{lang=ar}` and trailing link attributes: marks the markup removed, tags languages. */
function applyFwmdSpans(u: Units, lang: Lang, base: SpanLang, diagnostics: Diagnostic[]): Marked {
  const sc = new Uint16Array(u.n);
  let co = 0;
  for (let k = 0; k < u.n; k++) {
    const kind = u.kind[k] as number;
    sc[k] =
      kind === BREAK
        ? 0xe000
        : kind === LINK_END
          ? 0xe001
          : u.rawLen[k] !== u.len[k]
            ? 0xe002 // escapes never act as markup
            : (u.codes[co] as number);
    co += u.len[k] as number;
  }
  const s = decode(sc, 0, u.n);
  const removed = new Uint8Array(u.n);
  const langOf = new Uint16Array(u.n);
  const groups = new Int32Array(u.n);
  const table: SpanLang[] = [base];
  const drop = (a: number, b: number) => removed.fill(1, a, b);
  for (const m of s.matchAll(/\uE001\{[^{}\uE000\uE001]*\}/g))
    drop(m.index + 1, m.index + m[0].length);
  let g = 0;
  for (const m of s.matchAll(/\[([^[\]\uE000\uE001]*)\]\{([^{}\uE000\uE001]*)\}/g)) {
    const open = m.index;
    const inner = (m[1] as string).length;
    drop(open, open + 1);
    drop(open + 1 + inner, m.index + m[0].length);
    const r = attrLanguage(m[2] as string, lang);
    if (r.missing) {
      const first = open + 1 + inner + 1;
      const last = m.index + m[0].length - 1;
      diagnostics.push({
        severity: "error",
        code: r.missing === "vernacular" ? "fwmd.lang.no-vernacular" : "fwmd.lang.no-analysis",
        message:
          r.missing === "vernacular"
            ? "This span says .v, but the front matter has no `vernacular:` tag, so it has no language."
            : "This span says .a, but the front matter has no `analysis:` tag, so it has no language.",
        raw: [u.raw[first] as number, (u.raw[last] as number) + (u.rawLen[last] as number)],
      });
    }
    g++;
    const l = r.lang ?? (r.missing ? undefined : base);
    let at = table.indexOf(l);
    if (at < 0) at = table.push(l) - 1;
    for (let k = open + 1; k < open + 1 + inner; k++) {
      groups[k] = g;
      langOf[k] = at;
    }
  }
  return { removed, langOf, table, groups };
}

const WHITESPACE = /\s/;

/** The spans of one block: runs of its units in one language and group, ends trimmed, broken at `BREAK`. */
function toSpans(u: Units, marked?: Marked): Span[] {
  const spans: Span[] = [];
  const coff = new Int32Array(u.n + 1);
  for (let k = 0; k < u.n; k++) coff[k + 1] = (coff[k] as number) + (u.len[k] as number);
  /** A unit that is not text of the block: a marker, or markup removed. */
  const skipped = (k: number) => u.kind[k] !== TEXT || marked?.removed[k] === 1;
  const blank = (k: number) =>
    u.len[k] === 1 && WHITESPACE.test(String.fromCharCode(u.codes[coff[k] as number] as number));
  let first = -1;
  let last = -1;
  let curLang: SpanLang;
  let curGroup = 0;
  const flush = () => {
    let a = first;
    let b = last + 1;
    first = -1;
    last = -1;
    // Trim whitespace at both ends; an all-blank run is not prose.
    while (a < b && (skipped(a) || blank(a))) a++;
    while (b > a && (skipped(b - 1) || blank(b - 1))) b--;
    if (a >= b) return;
    const map = new OffsetMapBuilder();
    const codes = new Uint16Array((coff[b] as number) - (coff[a] as number));
    let n = 0;
    let from = -1;
    let to = -1;
    for (let k = a; k < b; k++) {
      if (skipped(k)) continue;
      const len = u.len[k] as number;
      const at = coff[k] as number;
      map.add(len, u.raw[k] as number, u.rawLen[k] as number);
      for (let c = 0; c < len; c++) codes[n++] = u.codes[at + c] as number;
      if (from < 0) from = k;
      to = k;
    }
    const text = decode(codes, 0, n);
    const raw: [number, number] = [
      u.raw[from] as number,
      (u.raw[to] as number) + (u.rawLen[to] as number),
    ];
    const m = map.build();
    spans.push(curLang ? { text, raw, map: m, languages: [curLang] } : { text, raw, map: m });
  };
  for (let k = 0; k < u.n; k++) {
    if (marked?.removed[k] === 1) continue;
    const kind = u.kind[k] as number;
    if (kind === BREAK) {
      flush();
      continue;
    }
    if (kind === LINK_END) continue;
    const l = marked ? marked.table[marked.langOf[k] as number] : undefined;
    const g = marked ? (marked.groups[k] as number) : 0;
    if (first >= 0 && (g !== curGroup || l !== curLang)) flush();
    curLang = l;
    curGroup = g;
    if (first < 0) first = k;
    last = k;
  }
  flush();
  return spans;
}

/**
 * The `\tx-<tag>` tier of each gloss fence (FWMD L2) is vernacular text a Guide's author wrote: the tier's words are a
 * span in the tag's language (a bare `\tx` takes the front matter's `vernacular:`), as the word line of the old
 * `{.interlinear}` div was. Morpheme, gloss and translation tiers are not wordforms and are not read here.
 */
const GLOSS_OPEN = /^[ \t>]*(`{3,}|~{3,})[ \t]*\{[^}\n]*\.gloss(?=[\s}])[^}\n]*\}[ \t]*$/;

function glossTierSpans(
  raw: string,
  vernacular: string | undefined,
  from = 0,
  to = raw.length,
  base = 0,
): Span[] {
  const spans: Span[] = [];
  const open = GLOSS_OPEN;
  let at = from + base;
  let fence: string | undefined;
  for (const line of (from === 0 && to === raw.length ? raw : raw.slice(from, to)).split("\n")) {
    const text = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (fence === undefined) {
      const m = open.exec(text);
      if (m) fence = m[1] as string;
    } else if (new RegExp(`^[ \\t>]*\\${fence[0]}{${fence.length},}[ \\t]*$`).test(text)) {
      fence = undefined;
    } else {
      const t = /^([ \t>]*\\tx(?:-(\S+))?)([ \t]+)(\S.*)$/.exec(text);
      if (t) {
        const tag = t[2] ?? vernacular;
        const start = at + (t[1] as string).length + (t[3] as string).length;
        const units: Unit[] = [];
        for (let i = 0; i < (t[4] as string).length; i++)
          units.push({ text: (t[4] as string)[i] as string, raw: start + i, rawLength: 1 });
        while (units.length > 0 && /^\s$/.test((units[units.length - 1] as Unit).text)) units.pop();
        const { text: decoded, map, raw: range } = spanFromUnits(units);
        spans.push(
          tag
            ? { text: decoded, raw: range, map, languages: [tag] }
            : { text: decoded, raw: range, map },
        );
      }
    }
    at += line.length + 1;
  }
  return spans;
}

/** Blocks of at least this many characters are parsed apart from the rest (#253). */
const MIN_PART = 4_000;

/**
 * Where the text may be cut into parts that are parsed one at a time, so a host can yield between them: at a blank line
 * followed by a line starting at column 0, which no block continues into except a list or a quote, whose text is the
 * same cut or not. A text with block HTML, a link reference definition or a fenced code block is not cut: what they
 * mean reaches across blank lines. A text with no blank line (one long paragraph) is one part.
 */
export function partsOf(text: string, minPart = MIN_PART, fencesOk = false): [number, number][] {
  return [...partBounds(text, minPart, fencesOk)];
}

/** Opens or closes a fence: a line whose first non-blank characters are three or more backticks or tildes. */
function fenceMark(text: string, pos: number, eol: number): string | undefined {
  let i = pos;
  while (i < eol && i < pos + 200 && (text.charCodeAt(i) === 32 || text.charCodeAt(i) === 9)) i++;
  const c = text.charCodeAt(i);
  // Almost every line is not a fence: no string is made for it (#442).
  if (c !== 96 && c !== 126) return undefined;
  let j = i;
  while (j < eol && j < pos + 200 && text.charCodeAt(j) === c) j++;
  return j - i >= 3 ? text.slice(i, j) : undefined;
}

/**
 * The parts `partsOf` finds, one at a time as the caller asks, so the scan of a 5 MB text is spread between the
 * parts the caller yields at instead of being one stretch of the host's time (#442).
 */
export function* partBounds(
  text: string,
  minPart = MIN_PART,
  fencesOk = false,
): Generator<[number, number]> {
  if (text.length < 2 * minPart) {
    yield [0, text.length];
    return;
  }
  // A fenced block is code or a gloss, and a blank line inside it does not end it: with `fencesOk` (a FWMD Guide, which
  // is full of them) the scan below keeps track of the fence it is in and never cuts inside one. Otherwise a fence stops the cut.
  if (/^[ \t]*</m.test(text) || text.includes("]:") || (!fencesOk && /`{3}|~{3}/.test(text))) {
    yield [0, text.length];
    return;
  }
  let fence: { ch: string; len: number } | undefined;
  let from = 0;
  let pos = 0;
  let afterBlank = false;
  while (pos < text.length) {
    let eol = text.indexOf("\n", pos);
    if (eol < 0) eol = text.length;
    let blank = true;
    for (let i = pos; i < eol; i++) {
      const c = text.charCodeAt(i);
      if (c !== 32 && c !== 9 && c !== 13) {
        blank = false;
        break;
      }
    }
    if (!blank && afterBlank && !fence && pos - from >= minPart) {
      const c = text.charCodeAt(pos);
      if (c !== 32 && c !== 9) {
        yield [from, pos];
        from = pos;
      }
    }
    if (fencesOk) {
      const mark = fenceMark(text, pos, eol);
      if (mark) {
        if (!fence) fence = { ch: mark.charAt(0), len: mark.length };
        else if (mark.charAt(0) === fence.ch && mark.length >= fence.len) fence = undefined;
      }
    }
    afterBlank = blank;
    pos = eol + 1;
  }
  yield [from, text.length];
}

/** `extractor.parts` with a chosen part size, for tests that need several parts in a small text (`Infinity`: one piece). */
export function* extractParts(
  raw: string,
  fwmd: boolean,
  minPart = MIN_PART,
): Generator<Extraction> {
  // The parser sees the text without its byte order mark; every offset it gives is shifted back by `shift`.
  const shift = bomLength(raw);
  const masked = mask(raw.slice(shift), fwmd);
  const lang: Lang = {};
  let divs: DivRegion[] = [];
  if (fwmd) {
    // Only the head is parsed: the front matter is the file's first lines, and the rest is not read here.
    const head = FRONT_MATTER.exec(raw.slice(shift))?.[0] ?? "";
    const fm = fwmdFrontMatter(head.replace(/\r\n/g, "\n"));
    lang.vernacular = fm?.vernacular;
    lang.analysis = fm?.analysis;
    divs = divRegions(raw, lang).regions;
  }
  // One part ahead, so a text of a single part is parsed as it is, not copied.
  const bounds = partBounds(masked, minPart, fwmd);
  let next = bounds.next();
  while (!next.done) {
    const [from, to] = next.value;
    next = bounds.next();
    const text = from === 0 && to === masked.length ? masked : masked.slice(from, to);
    const part = readMasked(text, from + shift, raw.length, fwmd, lang, divs);
    const spans = part.spans;
    // The gloss tiers of this part: a cut never falls inside a fence, so each fence is read whole in one part.
    if (fwmd)
      for (const span of glossTierSpans(raw, lang.vernacular, from + shift, to + shift))
        spans.push(span);
    if (fwmd) spans.sort((a, b) => a.raw[0] - b.raw[0]);
    yield part;
  }
}

/**
 * The prose spans of `text`, already masked (front matter and `:::` lines blanked), whose first character is at file
 * offset `base`; `divs` give the languages of fwmd regions, in file offsets.
 */
function readMasked(
  text: string,
  base: number,
  fileLength: number,
  fwmd: boolean,
  lang: Lang,
  divs: readonly DivRegion[],
): Extraction {
  const tree: Root = fromMarkdown(text, {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  });
  const c = new Collector(text, base, fileLength);
  c.walk(tree);
  const spans: Span[] = [];
  for (const items of c.blocks) {
    if (fwmd) {
      let k = 0;
      while (k < items.n && items.kind[k] !== TEXT) k++;
      const at = k < items.n ? items.raw[k] : undefined;
      const div = at === undefined ? undefined : divs.findLast((d) => d.start <= at && at < d.end);
      for (const span of toSpans(items, applyFwmdSpans(items, lang, div?.lang, c.diagnostics)))
        spans.push(span);
    } else {
      for (const span of toSpans(items)) spans.push(span);
    }
  }
  return { spans, diagnostics: c.diagnostics };
}

/** One block of a file, as the block reader finds it (`blocks/`). */
export interface MarkdownBlock {
  /** The block's text as it is in the file: with the byte order mark, front matter and `:::` lines if it holds them. */
  readonly text: string;
  /** File offset of `text`'s first character. */
  readonly start: number;
  readonly fileLength: number;
  readonly fwmd: boolean;
  /** File offset where the front matter ends (`bomLength` counted in), 0 when the file has none. */
  readonly frontMatterEnd: number;
  readonly vernacular?: string | undefined;
  readonly analysis?: string | undefined;
  /** Languages of the `:::` divs open where the block starts, outermost first. */
  readonly openDivs: readonly (string | undefined)[];
  /** Normalised labels of the link reference definitions the block uses; put before its text when it is read. */
  readonly definitions: readonly string[];
}

/**
 * What `extractParts` finds in one block, with offsets in the file: the block is read alone, with the definitions it
 * uses put **before** its text (one put after is swallowed by an unclosed fence or html block). The definitions' own
 * characters never reach a span, so no offset points into them.
 */
export function readMarkdownBlock(block: MarkdownBlock): Extraction {
  const shift = block.start === 0 ? bomLength(block.text) : 0;
  const base = block.start + shift;
  let body = block.text.slice(shift);
  const fm = block.frontMatterEnd - base;
  if (fm > 0) body = blank(body.slice(0, fm)) + body.slice(fm);
  const masked = block.fwmd ? body.replace(/^[ \t]*:::.*$/gm, blank) : body;
  const lang: Lang = { vernacular: block.vernacular, analysis: block.analysis };
  const divs = block.fwmd ? divRegions(body, lang, block.openDivs, base).regions : [];
  const head =
    block.definitions.length > 0 ? `${block.definitions.map(definitionOf).join("\n")}\n\n` : "";
  const part = readMasked(
    head + masked,
    base - head.length,
    block.fileLength,
    block.fwmd,
    lang,
    divs,
  );
  if (block.fwmd) {
    for (const span of glossTierSpans(body, lang.vernacular, 0, body.length, base))
      part.spans.push(span);
    part.spans.sort((a, b) => a.raw[0] - b.raw[0]);
  }
  return part;
}

/** Whether `first` (a block's first line) opens a gloss fence. */
export function isGlossOpen(first: string): boolean {
  return GLOSS_OPEN.test(first.replace(/^\uFEFF/, "").replace(/[\r\n]+$/, ""));
}

/**
 * What a fenced block or HTML block gives: nothing in Markdown (code and markup are not prose), and in fwmd the `\tx`
 * tiers of a gloss fence. A block that does not open with a gloss fence is empty without being read, so a fence as long
 * as the file costs nothing. `first` is the block's first line; `text` is called only when it opens a gloss.
 */
export function readScannedBlock(
  first: string,
  text: () => string | undefined,
  start: number,
  fwmd: boolean,
  vernacular: string | undefined,
): Extraction | undefined {
  if (!fwmd || !isGlossOpen(first)) return { spans: [], diagnostics: [] };
  const joined = text();
  if (joined === undefined) return undefined;
  // A byte order mark at the file's start is no text: the fence's first line must be seen without it.
  const shift = start === 0 ? bomLength(joined) : 0;
  const body = joined.slice(shift);
  return {
    spans: glossTierSpans(body, vernacular, 0, body.length, start + shift),
    diagnostics: [],
  };
}

/** The languages of the `:::` divs still open after `text`, when the ones in `open` were open before it. */
export function divStackAfter(
  text: string,
  lang: { vernacular?: string | undefined; analysis?: string | undefined },
  open: readonly (string | undefined)[],
): (string | undefined)[] {
  return divRegions(text, lang, open).stack;
}

/** A definition of `label` for a block to be read with: what it points at is never read. */
function definitionOf(label: string): string {
  return `[${label}]: <x>`;
}

function makeExtractor(id: string, kind: string, fwmd: boolean): Extractor {
  return {
    id,
    kinds: [kind],
    extract(raw) {
      const spans: Span[] = [];
      const diagnostics: Diagnostic[] = [];
      for (const part of extractParts(raw, fwmd)) {
        for (const span of part.spans) spans.push(span);
        for (const d of part.diagnostics) diagnostics.push(d);
      }
      return { spans, diagnostics };
    },
    parts: (raw) => extractParts(raw, fwmd),
  };
}

/** CommonMark prose: skips code, HTML, URLs, link targets and front matter. */
export const markdownExtractor: Extractor = makeExtractor("markdown", "markdown", false);

/** FieldWorks markdown: markdown plus FWMD language: `[text]{lang=..}` / `{.v}` / `{.a}` spans and `::: {lang=..}` divs. Unmarked text has no language. */
export const fwmdExtractor: Extractor = makeExtractor("fwmd", "fwmd", true);
