import { parseFrontMatter } from "@vern/fwmd";
import { decodeNamedCharacterReference } from "decode-named-character-reference";
import type { Nodes, PhrasingContent, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import { OffsetMapBuilder, SegmentPool, spanFromUnits, type Unit } from "./offset-map.ts";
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

  /** Empties it for the next block, keeping its arrays: a part of a 5 MB Guide has thousands of blocks (#442). */
  reset(): void {
    this.n = 0;
    this.nCodes = 0;
  }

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
    this.kind[this.n] = TEXT;
    this.codes[this.nCodes++] = code;
    this.n++;
  }

  text(raw: number, rawLen: number, d: string): void {
    this.reserve(1);
    this.raw[this.n] = raw;
    this.rawLen[this.n] = rawLen;
    this.len[this.n] = d.length;
    this.kind[this.n] = TEXT;
    for (let i = 0; i < d.length; i++) this.codes[this.nCodes++] = d.charCodeAt(i);
    this.n++;
  }

  mark(kind: typeof BREAK | typeof LINK_END): void {
    this.reserve(1);
    this.raw[this.n] = 0;
    this.rawLen[this.n] = 0;
    this.len[this.n] = 0;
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
  // `includes` is a fast scan; the multi-line regex over 5 MB is not, and almost every file has no fence (#442).
  if (fwmd && out.includes(":::")) out = out.replace(/^[ \t]*:::.*$/gm, blank);
  return out;
}

class Collector {
  readonly diagnostics: Diagnostic[] = [];
  /** The one `Units` every block is decoded into, and read from by `onBlock` before the next block starts. */
  private readonly items = new Units();
  private readonly onBlock: (items: Units) => void;
  private readonly src: string;
  private readonly base: number;
  private readonly fileLength: number;

  /** `src` is the part of the file this collector parses, which starts at file offset `base`. */
  constructor(src: string, base: number, fileLength: number, onBlock: (items: Units) => void) {
    this.onBlock = onBlock;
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
        const items = this.items;
        items.reset();
        for (const c of node.children) this.inline(c, items);
        this.onBlock(items);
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
 */
function divRegions(raw: string, lang: Lang): DivRegion[] {
  const out: DivRegion[] = [];
  if (!raw.includes(":::")) return out;
  const stack: DivRegion[] = [];
  for (const m of raw.matchAll(/^[ \t]*:{3,}[ \t]*(.*?)[ \t]*$/gm)) {
    const rest = m[1] as string;
    const at = m.index;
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
      end: raw.length,
      lang: own ?? stack.at(-1)?.lang,
    };
    stack.push(region);
    out.push(region);
  }
  return out;
}

/**
 * Working arrays for one block, kept between blocks and grown when a block needs more: a 5 MB Guide is 140,000 blocks,
 * and an array each per block is the allocation that drives the host's garbage collection (#442). The result of a block
 * is read before the next block is made, so one set is enough.
 */
const pool = new SegmentPool();
const builder = new OffsetMapBuilder(pool);
/** The language sets spans have, one array for each tag: a span's set is not changed by anyone, and 140,000 spans do not need 140,000 arrays. */
const languageSets = new Map<string, string[]>();
function languageSet(tag: string): string[] {
  let set = languageSets.get(tag);
  if (!set) {
    set = Object.freeze([tag]) as string[];
    // Tags come from a file's own markup: a file of thousands of tags does not make the table grow without bound.
    if (languageSets.size < 256) languageSets.set(tag, set);
  }
  return set;
}

const scratch = {
  sc: new Uint16Array(256),
  removed: new Uint8Array(256),
  langOf: new Uint16Array(256),
  groups: new Int32Array(256),
  coff: new Int32Array(257),
  codes: new Uint16Array(256),
};

/** Room in `scratch` for a block of `n` units, all zero where a block expects zeros. */
function scratchFor(n: number): void {
  if (scratch.sc.length < n) {
    const size = Math.max(n, scratch.sc.length * 2);
    scratch.sc = new Uint16Array(size);
    scratch.removed = new Uint8Array(size);
    scratch.langOf = new Uint16Array(size);
    scratch.groups = new Int32Array(size);
    scratch.coff = new Int32Array(size + 1);
  }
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
  scratchFor(u.n);
  const sc = scratch.sc;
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
  const { removed, langOf, groups } = scratch;
  removed.fill(0, 0, u.n);
  langOf.fill(0, 0, u.n);
  groups.fill(0, 0, u.n);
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
  scratchFor(u.n);
  const coff = scratch.coff;
  coff[0] = 0;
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
    const map = builder;
    map.reset();
    const need = (coff[b] as number) - (coff[a] as number);
    if (scratch.codes.length < need)
      scratch.codes = new Uint16Array(Math.max(need, scratch.codes.length * 2));
    const codes = scratch.codes;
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
    spans.push(
      curLang ? { text, raw, map: m, languages: languageSet(curLang) } : { text, raw, map: m },
    );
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
function glossTierSpans(
  raw: string,
  vernacular: string | undefined,
  from = 0,
  to = raw.length,
): Span[] {
  const spans: Span[] = [];
  const open = /^[ \t>]*(`{3,}|~{3,})[ \t]*\{[^}\n]*\.gloss(?=[\s}])[^}\n]*\}[ \t]*$/;
  let at = from;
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
  if (
    (text.includes("<") && /^[ \t]*</m.test(text)) ||
    text.includes("]:") ||
    (!fencesOk && /`{3}|~{3}/.test(text))
  ) {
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
  const masked = mask(raw, fwmd);
  const lang: Lang = {};
  let divs: DivRegion[] = [];
  if (fwmd) {
    // Only the head is parsed: the front matter is the file's first lines, and the rest is not read here.
    const head = FRONT_MATTER.exec(raw)?.[0] ?? "";
    const fm = parseFrontMatter(head.replace(/\r\n/g, "\n")).frontMatter;
    lang.vernacular = fm?.vernacular;
    lang.analysis = fm?.analysis;
    divs = divRegions(raw, lang);
  }
  // One part ahead, so a text of a single part is parsed as it is, not copied.
  const bounds = partBounds(masked, minPart, fwmd);
  let next = bounds.next();
  while (!next.done) {
    const [from, to] = next.value;
    next = bounds.next();
    const text = from === 0 && to === masked.length ? masked : masked.slice(from, to);
    const tree: Root = fromMarkdown(text, {
      extensions: [gfmTable()],
      mdastExtensions: [gfmTableFromMarkdown()],
    });
    const spans: Span[] = [];
    // The diagnostics of the spans come after those the walk made, as they did when every block was read after the walk.
    const spanDiagnostics: Diagnostic[] = [];
    const c = new Collector(text, from, masked.length, (items) => {
      if (fwmd) {
        let k = 0;
        while (k < items.n && items.kind[k] !== TEXT) k++;
        const at = k < items.n ? items.raw[k] : undefined;
        const div =
          at === undefined ? undefined : divs.findLast((d) => d.start <= at && at < d.end);
        for (const span of toSpans(items, applyFwmdSpans(items, lang, div?.lang, spanDiagnostics)))
          spans.push(span);
      } else {
        for (const span of toSpans(items)) spans.push(span);
      }
    });
    c.walk(tree);
    const diagnostics =
      spanDiagnostics.length > 0 ? [...c.diagnostics, ...spanDiagnostics] : c.diagnostics;
    // The gloss tiers of this part: a cut never falls inside a fence, so each fence is read whole in one part.
    if (fwmd) for (const span of glossTierSpans(raw, lang.vernacular, from, to)) spans.push(span);
    if (fwmd) spans.sort((a, b) => a.raw[0] - b.raw[0]);
    yield { spans, diagnostics };
  }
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
