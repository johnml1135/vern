import { SaxesParser } from "saxes";
import { AnnotatedTextBuilder, spanFromUnits, type Unit } from "./offset-map.ts";
import type { Extractor, Span } from "./types.ts";

/**
 * Config rule for one element path (O27). The first rule whose path matches an element applies.
 * Paths use local names (prefixes ignored), `/` between elements, `*` for any one element; a leading
 * `/` anchors at the root, otherwise the path matches the end of the element's path.
 */
export interface XmlRule {
  path: string;
  /** `text` marks prose, `inline` keeps the element's text in its parent's span, `skip` drops the subtree. */
  action?: "text" | "inline" | "skip";
  /** Fixed language for the element. */
  language?: string;
  /** Attribute names tried in order on the element and then its nearest ancestor that has one. */
  languageAttr?: readonly string[];
  /** Treat the element as `skip` when any listed attribute is present (and equals `value` if given). */
  skipWhen?: readonly { attr: string; value?: string }[];
}

export interface XmlOptions {
  id: string;
  kinds: readonly string[];
  rules?: readonly XmlRule[];
  /** `all` (default): every element's text is prose. `matched`: only inside elements a `text` rule matched. */
  prose?: "all" | "matched";
  /** Decodes format-specific escapes in a text node (units already XML-decoded). */
  unescape?: (units: Unit[]) => Unit[];
}

interface Frame {
  path: string[];
  attrs: Record<string, string>;
  lang: string | undefined;
  skip: boolean;
  prose: boolean;
  inline: boolean;
}

const PREDEFINED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decodeReference(body: string): string | undefined {
  if (body.startsWith("#")) {
    const hex = body[1] === "x";
    const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isNaN(code) || code > 0x10ffff ? undefined : String.fromCodePoint(code);
  }
  return PREDEFINED[body];
}

/** Aligns a raw text slice with its decoded value: references and CR/CRLF line ends become single units. */
export function alignXmlText(
  raw: string,
  rawStart: number,
  value: string,
  references = true,
): Unit[] {
  const out: Unit[] = [];
  let i = 0;
  let j = 0;
  while (i < raw.length && j < value.length) {
    const c = raw[i] as string;
    if (c === "&" && references) {
      const m = /^&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/.exec(raw.slice(i, i + 12));
      const d = m ? decodeReference(m[1] as string) : undefined;
      if (m && d !== undefined && value.startsWith(d, j)) {
        out.push({ text: d, raw: rawStart + i, rawLength: m[0].length });
        i += m[0].length;
        j += d.length;
        continue;
      }
    }
    if (c === "\r" && value[j] === "\n") {
      const len = raw[i + 1] === "\n" ? 2 : 1;
      out.push({ text: "\n", raw: rawStart + i, rawLength: len });
      i += len;
      j++;
      continue;
    }
    out.push({ text: c, raw: rawStart + i, rawLength: 1 });
    i++;
    j++;
  }
  return out;
}

const local = (name: string) => name.slice(name.indexOf(":") + 1);

function matches(pattern: string, path: readonly string[]): boolean {
  const anchored = pattern.startsWith("/");
  const segs = pattern.split("/").filter((s) => s !== "");
  if (anchored ? segs.length !== path.length : segs.length > path.length) return false;
  const tail = path.slice(path.length - segs.length);
  return segs.every((s, k) => s === "*" || s === tail[k]);
}

function findRule(rules: readonly XmlRule[], path: readonly string[]): XmlRule | undefined {
  return rules.find((r) => matches(r.path, path));
}

/**
 * Malformed input policy (best effort, since an editor buffer is often mid-edit): recoverable errors
 * (a bare `&`, an undefined or DTD-declared entity, an invalid character reference, an unquoted
 * attribute) keep the text node with the raw spelling as-is and parsing continues; structural errors
 * (mismatched or unclosed tags, where the element stack is unreliable) stop reading, and everything
 * complete before them is kept. Nothing is reported to the caller yet; a diagnostics channel on
 * `Extractor.extract` is a follow-up.
 */
// Offset maps: our OffsetMap (sorted [decodedIndex, rawOffset] checkpoints) already has the shape of
// cspell's SourceMap pairs, so it is unchanged; AnnotatedTextBuilder adds the LanguageTool API.
// Modelled on LanguageTool's AnnotatedText (checked text vs skipped markup in original offsets) and
// cspell's checkpoint source maps; the per-format rule sets follow the XLIFF 1.2/2.0, TMX 1.4 and
// .resx inline-code and attribute conventions. saxes `position` was verified empirically (UTF-16 units).
export function createXmlExtractor(opts: XmlOptions): Extractor {
  const rules = opts.rules ?? [];
  const matchedOnly = opts.prose === "matched";
  return {
    id: opts.id,
    kinds: opts.kinds,
    extract(raw) {
      const spans: Span[] = [];
      const stack: Frame[] = [];
      let run: Unit[] = [];
      let runLang: string | undefined;
      let lastEnd = 0;
      let failed = false;
      const RECOVERABLE =
        /undefined entity|malformed character entity|disallowed character|unquoted attribute value|duplicate attribute|attribute without value/;

      const flush = () => {
        let a = 0;
        let b = run.length;
        while (a < b && /^\s$/.test((run[a] as Unit).text) && !(run[a] as Unit).keep) a++;
        while (b > a && /^\s$/.test((run[b - 1] as Unit).text) && !(run[b - 1] as Unit).keep) b--;
        const units = run.slice(a, b);
        run = [];
        if (units.length === 0) return;
        const s = spanFromUnits(units);
        spans.push(runLang ? { ...s, languages: [runLang] } : s);
      };

      const add = (units: Unit[], frame: Frame) => {
        if (run.length > 0 && runLang !== frame.lang) flush();
        runLang = frame.lang;
        run.push(...units);
      };

      // A bare `&` makes saxes swallow the rest of the document; blank it (same length, so offsets
      // hold) and let the aligners read the original `&` from `raw`.
      const safe = raw.replace(/&(?!(?:#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z_][\w.-]*);)/g, "\uE000");
      const p = new SaxesParser({ position: true });
      p.on("error", (e) => {
        if (!RECOVERABLE.test(e.message)) failed = true;
      });
      // saxes reports these events just before or after their closing `>`; find it either way.
      const afterGt = () => raw.indexOf(">", p.position - 1) + 1;
      const mark = () => {
        lastEnd = afterGt();
      };
      for (const ev of ["comment", "processinginstruction", "xmldecl", "doctype"] as const) {
        p.on(ev, mark);
      }
      const addText = (units: Unit[], top: Frame) =>
        add(opts.unescape ? opts.unescape(units) : units, top);
      p.on("cdata", (text) => {
        const top = stack[stack.length - 1];
        const end = afterGt();
        if (top && !top.skip && top.prose && !failed) {
          // lastEnd is the `<` that opens the section, so the content starts 9 units later.
          const start = lastEnd + "<![CDATA[".length;
          addText(alignXmlText(raw.slice(start, end - 3), start, text, false), top);
        }
        lastEnd = end;
      });
      p.on("text", (text) => {
        const top = stack[stack.length - 1];
        // The event fires on the `<` that ends the text, one unit before `position`.
        const start = lastEnd;
        lastEnd = p.position - 1;
        if (!top || top.skip || !top.prose || failed) return;
        addText(alignXmlText(raw.slice(start, p.position - 1), start, text), top);
      });
      p.on("opentag", (node) => {
        if (failed) return;
        const parent = stack[stack.length - 1];
        const attrs = node.attributes as Record<string, string>;
        const path = [...(parent?.path ?? []), local(node.name)];
        const rule = parent?.skip ? undefined : findRule(rules, path);
        const skipWhen = rule?.skipWhen?.some(
          (w) => w.attr in attrs && (w.value === undefined || attrs[w.attr] === w.value),
        );
        const skip = !!parent?.skip || rule?.action === "skip" || !!skipWhen;
        const inline = !skip && rule?.action === "inline" && !!parent?.prose;
        const prose = matchedOnly ? !!parent?.prose || rule?.action === "text" : true;
        if (!inline) flush();
        let lang = parent?.lang;
        if (rule?.language && !("xml:lang" in attrs)) lang = rule.language;
        else if ("xml:lang" in attrs)
          lang = attrs["xml:lang"] === "" ? undefined : attrs["xml:lang"];
        if (rule?.languageAttr && !rule.language) {
          // Nearest declaration wins: on each element from this one up, xml:lang first, then the rule's names.
          for (const a of [attrs, ...stack.map((f) => f.attrs).reverse()]) {
            if ("xml:lang" in a) {
              lang = a["xml:lang"] === "" ? undefined : a["xml:lang"];
              break;
            }
            const name = rule.languageAttr.find((n) => a[n]);
            if (name) {
              lang = a[name];
              break;
            }
          }
        }
        stack.push({ path, attrs, lang, skip, prose, inline });
        lastEnd = p.position;
      });
      p.on("closetag", () => {
        if (failed) return;
        const f = stack.pop();
        if (f && (f.skip || !f.inline)) flush();
        lastEnd = p.position;
      });

      try {
        p.write(safe).close();
      } catch {
        failed = true;
      }
      flush();
      return { spans, diagnostics: [] };
    },
  };
}

/**
 * Android string-resource text rules (aapt): `\n`, `\t`, `\'`, `\"`, `\\`, `\@`, `\?` and `\uXXXX` are
 * escapes (an unknown escape yields its character); an unescaped `"` toggles a quoted region and is
 * skipped; outside quotes runs of whitespace collapse to one space, inside quotes whitespace is kept
 * (and protected from edge trimming).
 */
function androidEscapes(units: Unit[]): Unit[] {
  const out: Unit[] = [];
  const literal = (u: Unit | undefined) => !!u && u.text.length === 1 && u.rawLength === 1;
  let quoted = false;
  for (let k = 0; k < units.length; k++) {
    const u = units[k] as Unit;
    if (!literal(u)) {
      out.push(u);
      continue;
    }
    if (u.text === '"') {
      quoted = !quoted; // markup: skipped, still counted in raw offsets
      continue;
    }
    if (u.text === "\\" && literal(units[k + 1])) {
      const c = (units[k + 1] as Unit).text;
      if (c === "u") {
        const hex = units.slice(k + 2, k + 6);
        const h = hex.map((x) => x.text).join("");
        if (hex.length === 4 && hex.every(literal) && /^[0-9a-fA-F]{4}$/.test(h)) {
          out.push({
            text: String.fromCharCode(Number.parseInt(h, 16)),
            raw: u.raw,
            rawLength: 6,
            keep: true,
          });
          k += 5;
          continue;
        }
      }
      const text = c === "n" ? "\n" : c === "t" ? "\t" : c;
      out.push({ text, raw: u.raw, rawLength: 2, keep: true });
      k += 1;
      continue;
    }
    if (/^\s$/.test(u.text)) {
      if (quoted) {
        out.push({ ...u, keep: true });
        continue;
      }
      // Collapse an unquoted whitespace run into one space unit covering the whole run.
      let n = k;
      while (
        n + 1 < units.length &&
        literal(units[n + 1]) &&
        /^\s$/.test((units[n + 1] as Unit).text)
      )
        n++;
      out.push({ text: " ", raw: u.raw, rawLength: (units[n] as Unit).raw + 1 - u.raw });
      k = n;
      continue;
    }
    out.push(quoted ? { ...u, keep: true } : u);
  }
  return out;
}

// HTML tags (from CDATA or escaped as &lt;b&gt;) and printf-style specifiers are not prose.
const ANDROID_MARKUP =
  /<\/?[A-Za-z][^<>]*>|%%|%(?:\d+\$)?[-#+0,(]*\d*(?:\.\d+)?[sSdDfFxXoOeEgGcCbBhHn]/g;

/**
 * Android text: escapes and quoting (aapt rules), then HTML tags and format specifiers become markup
 * that still counts in raw offsets. Built with {@link AnnotatedTextBuilder}.
 */
export function unescapeAndroid(input: Unit[]): Unit[] {
  const units = androidEscapes(input);
  const decoded = units.map((u) => u.text).join("");
  const first = units[0];
  if (!first) return units;
  // Decoded index of each unit start, to turn regex matches into unit ranges.
  const starts: number[] = [];
  let at = 0;
  for (const u of units) {
    starts.push(at);
    at += u.text.length;
  }
  const b = new AnnotatedTextBuilder(first.raw);
  let k = 0;
  const copy = (until: number) => {
    for (; k < units.length && (starts[k] as number) < until; k++) {
      const u = units[k] as Unit;
      b.markup(u.raw - b.position); // syntax skipped between units (quotes)
      b.interpret(u.text, u.rawLength, u.keep);
    }
  };
  for (const m of decoded.matchAll(ANDROID_MARKUP)) {
    copy(m.index);
    const from = k;
    while (k < units.length && (starts[k] as number) < m.index + m[0].length) k++;
    const last = units[k - 1];
    if (k > from && last) b.markup(last.raw + last.rawLength - b.position);
  }
  copy(decoded.length);
  return b.units();
}

const NO = [{ attr: "translate", value: "no" }];
const XLIFF_INLINE = ["g", "pc", "hi"];
const XLIFF_CODES = ["ph", "bpt", "ept", "it", "sc", "ec", "x", "bx", "ex", "note"];

/** Generic XML: every element's text, languages from `xml:lang`. */
export const xmlExtractor: Extractor = createXmlExtractor({ id: "xml", kinds: ["xml"] });

export const xliffExtractor: Extractor = createXmlExtractor({
  id: "xliff",
  kinds: ["xliff"],
  prose: "matched",
  rules: [
    // translate="no" (1.2 and 2.0) and protected marks are not prose.
    ...["trans-unit", "unit", "group"].map((path) => ({ path, skipWhen: NO })),
    { path: "mrk", action: "inline", skipWhen: [...NO, { attr: "mtype", value: "protected" }] },
    {
      path: "source",
      action: "text",
      languageAttr: ["source-language", "srcLang"],
      skipWhen: NO,
    },
    {
      path: "target",
      action: "text",
      languageAttr: ["target-language", "trgLang"],
      skipWhen: NO,
    },
    ...XLIFF_CODES.map((path) => ({ path, action: "skip" as const })),
    ...XLIFF_INLINE.map((path) => ({ path, action: "inline" as const })),
  ],
});

export const tmxExtractor: Extractor = createXmlExtractor({
  id: "tmx",
  kinds: ["tmx"],
  prose: "matched",
  rules: [
    { path: "seg", action: "text", languageAttr: ["xml:lang", "lang"] },
    ...["bpt", "ept", "ph", "it", "ut"].map((path) => ({ path, action: "skip" as const })),
    ...["hi", "sub"].map((path) => ({ path, action: "inline" as const })),
  ],
});

const UNTRANSLATABLE = [{ attr: "translatable", value: "false" }];
const ANDROID_ITEMS = ["resources/string", "string-array/item", "plurals/item"];
export const androidStringsExtractor: Extractor = createXmlExtractor({
  id: "android-strings",
  kinds: ["android-strings"],
  prose: "matched",
  unescape: unescapeAndroid,
  rules: [
    // translatable="false" on a container applies to its items (skip is inherited).
    ...["string-array", "plurals"].map((path) => ({ path, skipWhen: UNTRANSLATABLE })),
    ...ANDROID_ITEMS.map((path) => ({
      path,
      action: "text" as const,
      skipWhen: UNTRANSLATABLE,
    })),
    { path: "g", action: "skip" },
    ...["b", "i", "u", "a", "em", "strong", "font", "small", "big", "sup", "sub", "annotation"].map(
      (path) => ({ path, action: "inline" as const }),
    ),
  ],
});

export const resxExtractor: Extractor = createXmlExtractor({
  id: "resx",
  kinds: ["resx"],
  prose: "matched",
  rules: [
    {
      path: "/root/data",
      skipWhen: [{ attr: "type" }, { attr: "mimetype" }],
    },
    { path: "/root/data/value", action: "text" },
  ],
});
