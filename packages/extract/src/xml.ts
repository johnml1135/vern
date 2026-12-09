import { SaxesParser } from "saxes";
import { AnnotatedTextBuilder, spanFromUnits, type Unit } from "./offset-map.ts";
import type { Diagnostic, Extractor, Span, SpanRole } from "./types.ts";

/**
 * Config rule for one element path (O27). The first rule whose path matches an element applies.
 * Paths use local names (prefixes ignored), `/` between elements, `*` for any one element; a leading
 * `/` anchors at the root, otherwise the path matches the end of the element's path.
 */
export interface XmlRule {
  path: string;
  /**
   * `text` marks prose, `inline` keeps the element's text in its parent's span, `skip` drops the subtree,
   * `code` drops the subtree like `skip` but is an inline code (XLIFF `<x/>`, TMX `<bpt>`): the sentence
   * around it stays one span.
   */
  action?: "text" | "inline" | "skip" | "code";
  /** Role of the spans from this element's text (inherited by its descendants) and its `attrs`. */
  role?: SpanRole;
  /** Attributes whose value is prose; each becomes its own span (document order) when the element is not skipped. */
  attrs?: readonly string[];
  /** Keep this element's text even inside a skipped ancestor (TMX `<sub>` inside `<bpt>`). */
  unskip?: boolean;
  /** Fixed language for the element. */
  language?: string;
  /** Attribute names tried in order on the element and then its nearest ancestor that has one. */
  languageAttr?: readonly string[];
  /** Treat the element as `skip` when any listed attribute is present (and equals `value` if given). */
  skipWhen?: readonly { attr: string; value?: string; pattern?: RegExp }[];
}

export interface XmlOptions {
  id: string;
  kinds: readonly string[];
  rules?: readonly XmlRule[];
  /** `all` (default): every element's text is prose. `matched`: only inside elements a `text` rule matched. */
  prose?: "all" | "matched";
  /** Decodes format-specific escapes in a text node (units already XML-decoded). */
  unescape?: (units: Unit[]) => Unit[];
  /** Drops a finished element-text span whose text is not prose (resx type names, sizes). Not applied to `attrs`. */
  dropSpan?: (text: string) => boolean;
}

interface Frame {
  path: string[];
  attrs: Record<string, string>;
  lang: string | undefined;
  skip: boolean;
  prose: boolean;
  inline: boolean;
  /** Inside an inline code: nothing here ends the surrounding span. */
  code: boolean;
  role: SpanRole | undefined;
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

/** XLIFF 1.2 `ctype="lb"`, XLIFF 2 `subType="xlf:lb"`, TMX `type="lb"` or `x-html-br`. */
const isLineBreak = (attrs: Record<string, string>) =>
  attrs.ctype === "lb" ||
  attrs.subType === "xlf:lb" ||
  attrs.type === "lb" ||
  attrs.type === "x-html-br";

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
 * complete before them is kept. Both are reported as diagnostics: `xml.recoverable` (warning) and
 * `xml.malformed` (error, only the first, since later ones are fallout). Text still open at the end of a
 * truncated file is kept.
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
      const diagnostics: Diagnostic[] = [];
      const stack: Frame[] = [];
      let run: Unit[] = [];
      let runLang: string | undefined;
      let runRole: SpanRole | undefined;
      let hasAttrSpans = false;
      let closing = false;
      let reported = false;
      let lastEnd = 0;
      let failed = false;
      const RECOVERABLE =
        /undefined entity|malformed character entity|disallowed character|unquoted attribute value|duplicate attribute|attribute without value/;

      const emit = (
        all: Unit[],
        lang: string | undefined,
        role: SpanRole | undefined,
        drop?: (text: string) => boolean,
      ) => {
        let a = 0;
        let b = all.length;
        while (a < b && /^\s$/.test((all[a] as Unit).text) && !(all[a] as Unit).keep) a++;
        while (b > a && /^\s$/.test((all[b - 1] as Unit).text) && !(all[b - 1] as Unit).keep) b--;
        const units = all.slice(a, b);
        if (units.length === 0) return;
        const s = spanFromUnits(units);
        if (drop?.(s.text)) return;
        spans.push({
          ...s,
          ...(lang ? { languages: [lang] } : {}),
          ...(role && role !== "prose" ? { role } : {}),
        });
      };

      const flush = () => {
        // Escapes (Android quoting) are read over the whole run, so state carries across inline elements.
        const units = opts.unescape && run.length > 0 ? opts.unescape(run) : run;
        run = [];
        emit(units, runLang, runRole, opts.dropSpan);
      };

      let afterCode = false; // an inline code sits between the run's end and the next text
      const add = (units: Unit[], frame: Frame) => {
        if (run.length > 0 && (runLang !== frame.lang || runRole !== frame.role)) flush();
        if (afterCode && run.length > 0 && /^\s$/.test((run[run.length - 1] as Unit).text)) {
          // `Click <x/> here` reads with one space.
          let k = 0;
          while (
            k < units.length &&
            /^\s$/.test((units[k] as Unit).text) &&
            !(units[k] as Unit).keep
          )
            k++;
          units = units.slice(k);
        }
        afterCode = false;
        runLang = frame.lang;
        runRole = frame.role;
        run.push(...units);
      };

      // A bare `&` makes saxes swallow the rest of the document; blank it (same length, so offsets
      // hold) and let the aligners read the original `&` from `raw`.
      const verbatim = [...raw.matchAll(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->/g)].map(
        (m) => [m.index, m.index + m[0].length] as const,
      );
      const safe = raw.replace(
        /&(?!(?:#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z_][\w.-]*);)/g,
        (_m, at: number) => {
          if (!verbatim.some(([a, b]) => at >= a && at < b)) {
            diagnostics.push({
              severity: "warning",
              code: "xml.recoverable",
              raw: [at, at + 1],
              message: "A bare & is not valid XML; it was kept as text.",
            });
          }
          return "\uE000";
        },
      );
      const p = new SaxesParser({ position: true });
      p.on("error", (e) => {
        const pos = Math.min(p.position, raw.length);
        let range: [number, number] = [Math.max(0, pos - 1), pos];
        if (RECOVERABLE.test(e.message)) {
          const amp = raw.lastIndexOf("&", Math.max(0, pos - 1));
          const semi = raw.indexOf(";", amp);
          if (/entity/.test(e.message) && amp >= 0 && semi >= 0 && pos - amp < 40) {
            range = [amp, semi + 1];
          }
          diagnostics.push({
            severity: "warning",
            code: "xml.recoverable",
            raw: range,
            message: e.message,
          });
        } else if (!reported) {
          reported = true; // later errors are fallout of the first
          // An unclosed tag is only found at the end; everything before it is sound, so keep reading.
          if (!closing) failed = true;
          diagnostics.push({
            severity: "error",
            code: "xml.malformed",
            raw: range,
            message: e.message,
          });
        }
      });
      // saxes reports these events just before or after their closing `>`; find it either way.
      const afterGt = () => raw.indexOf(">", p.position - 1) + 1;
      const mark = () => {
        lastEnd = afterGt();
      };
      for (const ev of ["comment", "processinginstruction", "xmldecl", "doctype"] as const) {
        p.on(ev, mark);
      }
      const addText = add;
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
        // The event fires on the `<` that ends the text, one unit before `position`; the last text node
        // of a truncated file ends at the end of the input instead.
        const end = raw[p.position - 1] === "<" ? p.position - 1 : p.position;
        const start = lastEnd;
        lastEnd = end;
        if (!top || top.skip || !top.prose || failed) return;
        addText(alignXmlText(raw.slice(start, end), start, text), top);
      });
      p.on("opentag", (node) => {
        if (failed) return;
        const parent = stack[stack.length - 1];
        const attrs = node.attributes as Record<string, string>;
        const path = [...(parent?.path ?? []), local(node.name)];
        const found = findRule(rules, path);
        const rule = parent?.skip && !found?.unskip ? undefined : found;
        const skipWhen = rule?.skipWhen?.some((w) => {
          const v = attrs[w.attr];
          return (
            v !== undefined &&
            (w.value === undefined || v === w.value) &&
            (!w.pattern || w.pattern.test(v))
          );
        });
        const unskipped = !!rule?.unskip && !!parent?.skip;
        const skip =
          (!!parent?.skip && !unskipped) ||
          rule?.action === "skip" ||
          rule?.action === "code" ||
          !!skipWhen;
        const code = !!parent?.code || rule?.action === "code";
        const inline = !skip && rule?.action === "inline" && !!parent?.prose;
        const prose = matchedOnly ? !!parent?.prose || rule?.action === "text" : true;
        // A line-break code ends the span; any other inline code keeps its sentence together.
        if ((!inline && !code) || (rule?.action === "code" && isLineBreak(attrs))) flush();
        if (code) afterCode = true;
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
        const role = rule?.role ?? parent?.role;
        stack.push({ path, attrs, lang, skip, prose, inline, code, role });
        lastEnd = p.position;
        if (rule?.attrs && !skip) {
          // Attribute values have no position in saxes: find them in the tag's own source.
          const end = afterGt();
          const open = raw.lastIndexOf("<", end - 1);
          const tag = raw.slice(open, end);
          for (const name of rule.attrs) {
            const decoded = attrs[name];
            if (decoded === undefined) continue;
            const m = new RegExp(
              `\\s${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
            ).exec(tag);
            const rawValue = m?.[1] ?? m?.[2];
            if (!m || rawValue === undefined) continue;
            const at = open + m.index + m[0].length - 1 - rawValue.length;
            const units = alignXmlText(rawValue, at, decoded).map((u) =>
              /^[\n\r\t]$/.test(u.text) ? { ...u, text: " " } : u,
            );
            hasAttrSpans = true;
            emit(units, lang, role);
          }
        }
      });
      p.on("closetag", () => {
        if (failed) return;
        const f = stack.pop();
        if (f && (f.skip || !f.inline) && !f.code) flush();
        lastEnd = p.position;
      });

      try {
        p.write(safe);
        closing = true;
        p.close();
      } catch (e) {
        // Backstop: with an error handler saxes does not throw on bad XML, so only a handler bug lands here.
        failed = true;
        if (!reported) {
          reported = true;
          diagnostics.push({
            severity: "error",
            code: "xml.malformed",
            raw: [Math.min(Math.max(lastEnd, 0), raw.length), raw.length],
            message: e instanceof Error ? e.message : String(e),
          });
        }
      }
      flush();
      if (hasAttrSpans) spans.sort((x, y) => x.raw[0] - y.raw[0]);
      return { spans, diagnostics };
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
  // Escapes and `&quot;` also count here: a decoded `"` that is not itself an escape is a quote.
  const plain = (u: Unit | undefined) => !!u && u.text.length === 1 && !u.keep;
  const adjacent = (a: Unit, b: Unit | undefined) => !!b && b.raw === a.raw + a.rawLength;
  let quoted = false;
  let spaced = false; // the last output is a collapsed space, so a following unquoted run adds none
  for (let k = 0; k < units.length; k++) {
    const u = units[k] as Unit;
    if (u.text === '"' && !u.keep) {
      quoted = !quoted; // markup: skipped, still counted in raw offsets (`"` or `&quot;`)
      continue;
    }
    if (!literal(u)) {
      out.push(u);
      spaced = false;
      continue;
    }
    const wasSpaced = spaced;
    spaced = false;
    const next = units[k + 1];
    if (u.text === "\\" && plain(next) && adjacent(u, next)) {
      const c = (next as Unit).text;
      const span = (next as Unit).raw + (next as Unit).rawLength - u.raw;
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
      out.push({ text, raw: u.raw, rawLength: span, keep: true });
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
        adjacent(units[n] as Unit, units[n + 1]) &&
        /^\s$/.test((units[n + 1] as Unit).text)
      )
        n++;
      const last = units[n] as Unit;
      if (wasSpaced)
        spaced = true; // joins the space before it (across an inline tag)
      else {
        out.push({ text: " ", raw: u.raw, rawLength: last.raw + 1 - u.raw });
        spaced = true;
      }
      k = n;
      continue;
    }
    out.push(quoted ? { ...u, keep: true } : u);
  }
  return out;
}

// HTML tags (from CDATA or escaped as &lt;b&gt;) and printf-style specifiers are not prose. A bare
// specifier (`%d`) is not read when glued to a preceding word (`20%off`); `%1$s` always is.
const TAG = /<\/?[A-Za-z][^<>]*>/g;
const SPECIFIER =
  /%%|%\d+\$[-#+0,(]*\d*(?:\.\d+)?[sSdDfFxXoOeEgGcCbBhHn]|%[-#+0,(]*\d*(?:\.\d+)?[sSdDfFxXoOeEgGcCbBhHn]/g;

/**
 * Specifier ranges. A bare one (`%d`) is markup unless the `%` is glued to a letter or digit before it
 * (`20%off`), except right after another specifier (`%d%s`). What follows does not matter (`%dKB`).
 */
function specifiers(decoded: string): [number, number][] {
  const out: [number, number][] = [];
  let last = -1;
  for (const m of decoded.matchAll(SPECIFIER)) {
    const bare = !m[0].startsWith("%%") && !m[0].includes("$");
    const prev = decoded[m.index - 1];
    if (bare && m.index !== last && prev !== undefined && /[\p{L}\p{N}]/u.test(prev)) continue;
    last = m.index + m[0].length;
    out.push([m.index, last]);
  }
  return out;
}
const VOID = /^(?:br|hr|img|wbr)$/i;

/**
 * Tags that are markup, as `[start, end)` decoded ranges: self-closing and void tags, and tags that pair
 * up (`<i>..</i>`). A lone `<b>` or `</b>` (`a<b>c`) is text.
 */
function markupTags(decoded: string): [number, number][] {
  const found: { name: string; at: number; end: number; kind: "open" | "close" | "single" }[] = [];
  for (const m of decoded.matchAll(TAG)) {
    const name = /^<\/?([A-Za-z][\w:-]*)/.exec(m[0])?.[1]?.toLowerCase() ?? "";
    const kind = m[0].startsWith("</")
      ? "close"
      : m[0].endsWith("/>") || VOID.test(name)
        ? "single"
        : "open";
    found.push({ name, at: m.index, end: m.index + m[0].length, kind });
  }
  const keep = new Set<number>();
  const open: number[] = [];
  found.forEach((t, k) => {
    if (t.kind === "single") keep.add(k);
    else if (t.kind === "open") open.push(k);
    else {
      for (let j = open.length - 1; j >= 0; j--) {
        if ((found[open[j] as number] as { name: string }).name === t.name) {
          keep.add(open[j] as number);
          keep.add(k);
          open.length = j;
          break;
        }
      }
    }
  });
  return found.filter((_, k) => keep.has(k)).map((t) => [t.at, t.end]);
}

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
  const ranges: [number, number][] = [...markupTags(decoded), ...specifiers(decoded)].sort(
    (x, y) => x[0] - y[0],
  );
  for (const [from0, to0] of ranges) {
    if (from0 < (starts[k] ?? decoded.length)) continue; // overlaps what was just skipped
    copy(from0);
    const from = k;
    while (k < units.length && (starts[k] as number) < to0) k++;
    const last = units[k - 1];
    if (k > from && last) b.markup(last.raw + last.rawLength - b.position);
  }
  copy(decoded.length);
  return b.units();
}

const NO = [{ attr: "translate", value: "no" }];
const XLIFF_INLINE = ["g", "pc", "hi"];
const XLIFF_CODES = ["ph", "bpt", "ept", "it", "sc", "ec", "x", "bx", "ex"];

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
    { path: "note", action: "skip" },
    // Inline codes leave their sentence in one span.
    ...XLIFF_CODES.map((path) => ({ path, action: "code" as const })),
    ...XLIFF_INLINE.map((path) => ({ path, action: "inline" as const })),
  ],
});

export const tmxExtractor: Extractor = createXmlExtractor({
  id: "tmx",
  kinds: ["tmx"],
  prose: "matched",
  rules: [
    { path: "seg", action: "text", languageAttr: ["xml:lang", "lang"] },
    // `sub` is translatable text inside a code element, so it is kept even there.
    { path: "sub", action: "inline", unskip: true },
    ...["bpt", "ept", "ph", "it", "ut"].map((path) => ({ path, action: "code" as const })),
    { path: "hi", action: "inline" },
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

// WinForms designer resources mixed into .resx files: `>>button1.Name`, `$this.Name`, and property
// values that are layout or type data, not words.
const WINFORMS_NAME =
  /^(?:>>|\$)|\.(?:Location|Size|MaximumSize|MinimumSize|ClientSize|AutoScaleDimensions|TabIndex|Anchor|Dock|Visible|Enabled|Padding|Margin|ImeMode|Localizable|Locked|AutoSize|Font|TextAlign|ImageAlign|RightToLeft|Checked|ReadOnly|Multiline|WordWrap)$/;
const WINFORMS_VALUE = [
  /^(?:true|false)$/i,
  /^-?\d+(?:\.\d+)?$/,
  /^-?\d+(?:, ?-?\d+)+$/,
  /^[\w.+`]+(?:\[\])?, [\w.]+(?:, (?:Version|Culture|PublicKeyToken)=[^,]+)+$/,
];

export const resxExtractor: Extractor = createXmlExtractor({
  id: "resx",
  kinds: ["resx"],
  prose: "matched",
  dropSpan: (text) => WINFORMS_VALUE.some((re) => re.test(text)),
  rules: [
    {
      path: "/root/data",
      skipWhen: [{ attr: "type" }, { attr: "mimetype" }, { attr: "name", pattern: WINFORMS_NAME }],
    },
    { path: "/root/data/value", action: "text" },
  ],
});
