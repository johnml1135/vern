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
  /** Language set for ws ids and the vernacular marker. */
  ws(id: string): string;
  vernacular?: string;
}

/** A `{.v}` span in a file that names no vernacular writing system; the host picks the language. */
const UNNAMED_VERNACULAR = Symbol("unnamed vernacular");
type SpanLang = string | typeof UNNAMED_VERNACULAR | undefined;

function attrLanguage(attrs: string, lang: Lang): SpanLang {
  const ws = /(?:^|\s)ws=(?:"([^"]*)"|'([^']*)'|([^\s}]+))/.exec(attrs);
  if (ws) {
    const id = (ws[1] ?? ws[2] ?? ws[3]) as string;
    return lang.ws(id);
  }
  if (/(?:^|\s)\.v(?=\s|$)/.test(attrs)) return lang.vernacular ?? UNNAMED_VERNACULAR;
  return undefined;
}

/** Applies fwmd bracketed spans `[x]{ws=ar}` and trailing link attributes: removes the markup, tags languages. */
function applyFwmdSpans(
  items: Item[],
  lang: Lang,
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
  const langs = new Array<SpanLang>(items.length).fill(undefined);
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
    const l = attrLanguage(m[2] as string, lang);
    g++;
    for (let k = open + 1; k < open + 1 + inner; k++) {
      groups[k] = g;
      langs[k] = l;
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
    spans.push(
      curLang === UNNAMED_VERNACULAR
        ? { text, raw, map, vernacular: true }
        : curLang
          ? { text, raw, map, languages: [curLang] }
          : { text, raw, map },
    );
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
      let lang: Lang = { ws: (id) => id };
      if (fwmd) {
        const fm = parseFrontMatter(raw.replace(/\r\n/g, "\n")).frontMatter;
        const ws = fm?.writingSystems ?? {};
        lang = {
          ws: (id) => ws[id]?.lang ?? id,
          vernacular: fm?.vernacular ? (ws[fm.vernacular]?.lang ?? fm.vernacular) : undefined,
        };
      }
      const spans: Span[] = [];
      for (const items of c.blocks) {
        if (fwmd) {
          const r = applyFwmdSpans(items, lang);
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
      return { spans, diagnostics: c.diagnostics };
    },
  };
}

/** CommonMark prose: skips code, HTML, URLs, link targets and front matter. */
export const markdownExtractor: Extractor = makeExtractor("markdown", "markdown", false);

/** FieldWorks markdown: markdown plus `[text]{ws=..}` / `{.v}` language spans. */
export const fwmdExtractor: Extractor = makeExtractor("fwmd", "fwmd", true);
