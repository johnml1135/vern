import { parseFrontMatter } from "@vern/fwmd";
import { decodeNamedCharacterReference } from "decode-named-character-reference";
import type { Nodes, PhrasingContent, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import { spanFromUnits, type Unit } from "./offset-map.ts";
import type { Diagnostic, Extractor, Span } from "./types.ts";

const BREAK = Symbol("break");
const LINK_END = Symbol("linkEnd");
type Item = Unit | typeof BREAK | typeof LINK_END;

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

/**
 * Aligns a text node's raw source with its decoded value. Backslash escapes and character references
 * become one unit covering their whole raw spelling; characters micromark dropped (indent after a
 * line break, trailing spaces) are skipped.
 */
export function alignText(raw: string, rawStart: number, value: string): Unit[] {
  const out: Unit[] = [];
  let i = 0;
  let j = 0;
  while (i < raw.length && j < value.length) {
    const c = raw[i] as string;
    const next = raw[i + 1];
    if (c === "\\" && next !== undefined && ASCII_PUNCT.test(next) && value[j] === next) {
      out.push({ text: next, raw: rawStart + i, rawLength: 2 });
      i += 2;
      j += 1;
      continue;
    }
    if (c === "&") {
      const m = ENTITY.exec(raw.slice(i, i + 40));
      const d = m ? decodeEntity(m[1] as string) : false;
      if (m && d !== false && value.startsWith(d, j)) {
        out.push({ text: d, raw: rawStart + i, rawLength: m[0].length });
        i += m[0].length;
        j += d.length;
        continue;
      }
    }
    if (c === value[j]) {
      out.push({ text: c, raw: rawStart + i, rawLength: 1 });
      j++;
    } else if (value[j] === "\uFFFD") {
      // micromark turns NUL into U+FFFD; keep the pair aligned so the rest of the node survives.
      out.push({ text: "\uFFFD", raw: rawStart + i, rawLength: 1 });
      j++;
    }
    i++;
  }
  return out;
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
  readonly blocks: Item[][] = [];
  readonly diagnostics: Diagnostic[] = [];
  private readonly raw: string;
  constructor(raw: string) {
    this.raw = raw;
  }

  private inline(node: PhrasingContent, out: Item[]): void {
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
            raw: [0, this.raw.length],
          });
          return;
        }
        for (const item of alignText(this.raw.slice(start, end), start, node.value)) out.push(item);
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
        out.push(LINK_END);
        return;
      default:
        // Code, HTML, images, hard breaks: not prose, and words never join across them.
        out.push(BREAK);
    }
  }

  walk(node: Nodes): void {
    switch (node.type) {
      case "paragraph":
      case "heading":
      case "tableCell": {
        const items: Item[] = [];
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
 */
function divRegions(raw: string, lang: Lang): DivRegion[] {
  const out: DivRegion[] = [];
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

/** Applies fwmd bracketed spans `[x]{lang=ar}` and trailing link attributes: removes the markup, tags languages. */
function applyFwmdSpans(
  items: Item[],
  lang: Lang,
  base: SpanLang,
  diagnostics: Diagnostic[],
): { items: Item[]; langs: SpanLang[]; groups: number[] } {
  const ch = items.map((it) =>
    it === BREAK
      ? "\uE000"
      : it === LINK_END
        ? "\uE001"
        : it.rawLength !== it.text.length
          ? "\uE002" // escapes never act as markup
          : (it.text[0] as string),
  );
  const s = ch.join("");
  const removed = new Array<boolean>(items.length).fill(false);
  const langs = new Array<SpanLang>(items.length).fill(base);
  const groups = new Array<number>(items.length).fill(0);
  const drop = (a: number, b: number) => {
    for (let k = a; k < b; k++) removed[k] = true;
  };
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
      const first = items[open + 1 + inner + 1] as Unit;
      const last = items[m.index + m[0].length - 1] as Unit;
      diagnostics.push({
        severity: "error",
        code: r.missing === "vernacular" ? "fwmd.lang.no-vernacular" : "fwmd.lang.no-analysis",
        message:
          r.missing === "vernacular"
            ? "This span says .v, but the front matter has no `vernacular:` tag, so it has no language."
            : "This span says .a, but the front matter has no `analysis:` tag, so it has no language.",
        raw: [first.raw, last.raw + last.rawLength],
      });
    }
    g++;
    for (let k = open + 1; k < open + 1 + inner; k++) {
      groups[k] = g;
      langs[k] = r.lang ?? (r.missing ? undefined : base);
    }
  }
  const keep: Item[] = [];
  const kl: SpanLang[] = [];
  const kg: number[] = [];
  items.forEach((it, k) => {
    if (removed[k]) return;
    keep.push(it);
    kl.push(langs[k]);
    kg.push(groups[k] as number);
  });
  return { items: keep, langs: kl, groups: kg };
}

function toSpans(
  items: readonly Item[],
  langs: readonly SpanLang[],
  groups: readonly number[],
): Span[] {
  const spans: Span[] = [];
  let cur: Unit[] = [];
  let curLang: SpanLang;
  let curGroup = 0;
  const flush = () => {
    // Trim whitespace at both ends; an all-blank run is not prose.
    let a = 0;
    let b = cur.length;
    while (a < b && /^\s$/.test((cur[a] as Unit).text)) a++;
    while (b > a && /^\s$/.test((cur[b - 1] as Unit).text)) b--;
    const units = cur.slice(a, b);
    cur = [];
    if (units.length === 0) return;
    const { text, map, raw } = spanFromUnits(units);
    spans.push(curLang ? { text, raw, map, languages: [curLang] } : { text, raw, map });
  };
  items.forEach((it, k) => {
    if (it === BREAK) {
      flush();
      return;
    }
    if (it === LINK_END) return;
    const l = langs[k];
    const g = groups[k] as number;
    if (cur.length > 0 && (g !== curGroup || l !== curLang)) flush();
    curLang = l;
    curGroup = g;
    cur.push(it);
  });
  flush();
  return spans;
}

/**
 * The `\tx-<tag>` tier of each gloss fence (FWMD L2) is vernacular text a Guide's author wrote: the tier's words are a
 * span in the tag's language (a bare `\tx` takes the front matter's `vernacular:`), as the word line of the old
 * `{.interlinear}` div was. Morpheme, gloss and translation tiers are not wordforms and are not read here.
 */
function glossTierSpans(raw: string, vernacular: string | undefined): Span[] {
  const spans: Span[] = [];
  const open = /^[ \t>]*(`{3,}|~{3,})[ \t]*\{[^}\n]*\.gloss(?=[\s}])[^}\n]*\}[ \t]*$/;
  let at = 0;
  let fence: string | undefined;
  for (const line of raw.split("\n")) {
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

function makeExtractor(id: string, kind: string, fwmd: boolean): Extractor {
  return {
    id,
    kinds: [kind],
    extract(raw) {
      const masked = mask(raw, fwmd);
      const tree: Root = fromMarkdown(masked, {
        extensions: [gfmTable()],
        mdastExtensions: [gfmTableFromMarkdown()],
      });
      const c = new Collector(masked);
      c.walk(tree);
      const lang: Lang = {};
      let divs: DivRegion[] = [];
      if (fwmd) {
        const fm = parseFrontMatter(raw.replace(/\r\n/g, "\n")).frontMatter;
        lang.vernacular = fm?.vernacular;
        lang.analysis = fm?.analysis;
        divs = divRegions(raw, lang);
      }
      const spans: Span[] = [];
      for (const items of c.blocks) {
        if (fwmd) {
          const at = (items.find((it) => typeof it === "object") as Unit | undefined)?.raw;
          const div =
            at === undefined ? undefined : divs.findLast((d) => d.start <= at && at < d.end);
          const r = applyFwmdSpans(items, lang, div?.lang, c.diagnostics);
          for (const span of toSpans(r.items, r.langs, r.groups)) spans.push(span);
        } else {
          for (const span of toSpans(
            items,
            [],
            items.map(() => 0),
          ))
            spans.push(span);
        }
      }
      if (fwmd) {
        spans.push(...glossTierSpans(raw, lang.vernacular));
        spans.sort((a, b) => a.raw[0] - b.raw[0]);
      }
      return { spans, diagnostics: c.diagnostics };
    },
  };
}

/** CommonMark prose: skips code, HTML, URLs, link targets and front matter. */
export const markdownExtractor: Extractor = makeExtractor("markdown", "markdown", false);

/** FieldWorks markdown: markdown plus FWMD language: `[text]{lang=..}` / `{.v}` / `{.a}` spans and `::: {lang=..}` divs. Unmarked text has no language. */
export const fwmdExtractor: Extractor = makeExtractor("fwmd", "fwmd", true);
