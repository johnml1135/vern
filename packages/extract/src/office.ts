import { SaxesParser } from "saxes";
import yauzl from "yauzl";
import { identityMap } from "./offset-map.ts";
import type { Extractor, Span } from "./types.ts";

/**
 * Word (.docx) and OpenDocument (.odt) text, read only (#231). A Writer's draft lives in a zip of XML, so a host reads
 * the file's bytes with `readSourceText` and gets the document as plain text: one paragraph per line. A "line" of a
 * `.docx` or `.odt` is therefore the paragraph's number, counted from 1 in document order with empty paragraphs
 * counted too (a table cell's paragraphs and a list item's count as paragraphs; a Word line wrap is not a line). That
 * is the place Search and Words show. Never written back.
 *
 * Read: `word/document.xml` (w:p paragraphs, w:t text, w:tab, w:br) and `content.xml` (text:p, text:h, text:span,
 * text:s, text:tab, text:line-break). Not read: footnotes, headers and footers, comments, deleted text of tracked
 * changes, hidden text, text boxes' fallback copies. Language per span is not read yet (w:lang and fo:language are ignored, so the
 * project default applies).
 */

/** Limits on a zip taken from a user's folder: what it may hold and how large it may unpack to. */
export const OFFICE_LIMITS = {
  /** Entries in the zip's directory. A real document has tens. */
  maxEntries: 10_000,
  /** Bytes the one XML part may unpack to. */
  maxPartBytes: 64 * 1024 * 1024,
  /** Bytes all the parts read from one file may unpack to. */
  maxTotalBytes: 80 * 1024 * 1024,
} as const;

const TOO_LARGE = `a part of it unpacks past ${OFFICE_LIMITS.maxPartBytes / 1024 / 1024} MB or the parts past ${OFFICE_LIMITS.maxTotalBytes / 1024 / 1024} MB in all (a fixed limit, not a setting)`;

/** A file that is not read, with the reason in a Writer's words. */
export class OfficeRefused extends Error {}

/** A language a draft declares for a range of its text: UTF-16 offsets into the paragraphs joined with newlines. */
export interface LanguageRun {
  readonly start: number;
  readonly end: number;
  /** A BCP 47 tag as the document gives it (`ta-IN`, `en-US`). */
  readonly lang: string;
}

/** The text of a draft with the languages it declares. */
export interface OfficeText {
  readonly paragraphs: string[];
  readonly languageRuns: LanguageRun[];
}

/** What a host reads of a file: its text, and for a draft the languages it declares (absent when it declares none). */
export interface SourceRead {
  readonly text: string;
  readonly languageRuns?: readonly LanguageRun[];
  /** Runs whose declared language was not followed because the text is in another script (`trustRuns`). */
  readonly languagesIgnored?: readonly IgnoredLanguage[];
}

/** Text of one script that a document marks with a language written in another: `count` runs of Tamil marked `en-US`. */
export interface IgnoredLanguage {
  /** The script of the text, in English (`Tamil`). */
  readonly script: string;
  readonly lang: string;
  readonly count: number;
}

const OFFICE_EXTENSIONS = [".docx", ".odt"] as const;

/** Whether the file's name says it is a zip of a document, not text: it is read with `readSourceText`. */
export const isOfficeFile = (path: string): boolean => {
  const p = path.toLowerCase();
  return OFFICE_EXTENSIONS.some((e) => p.endsWith(e));
};

/**
 * The text of a file's bytes: UTF-8 for a text file, the paragraphs for a `.docx` or `.odt`. Rejects with
 * `OfficeRefused` for a document it will not read (not a zip, password protected, too large, damaged).
 */
export async function readSourceText(path: string, bytes: Uint8Array): Promise<string> {
  return (await readSource(path, bytes)).text;
}

/** `readSourceText` with the languages a draft declares (#407): the one place bytes become a file's text and languages. */
export async function readSource(path: string, bytes: Uint8Array): Promise<SourceRead> {
  if (!isOfficeFile(path)) return { text: new TextDecoder("utf-8").decode(bytes) };
  const doc = await officeText(path.toLowerCase().endsWith(".docx") ? "docx" : "odt", bytes);
  const text = doc.paragraphs.join("\n");
  const runs = doc.languageRuns;
  const ignored: IgnoredLanguage[] = [];
  return {
    text,
    ...(runs.length > 0 ? { languageRuns: runs } : {}),
    ...(ignored.length > 0 ? { languagesIgnored: ignored } : {}),
  };
}

// ISO 15924 codes of the scripts a run is sorted into; a letter in none of them counts for no script.
const SCRIPT_CODES = [
  "Latn",
  "Taml",
  "Arab",
  "Hebr",
  "Deva",
  "Beng",
  "Guru",
  "Gujr",
  "Orya",
  "Telu",
  "Knda",
  "Mlym",
  "Sinh",
  "Thai",
  "Laoo",
  "Tibt",
  "Mymr",
  "Khmr",
  "Hani",
  "Hira",
  "Kana",
  "Hang",
  "Cyrl",
  "Grek",
  "Armn",
  "Geor",
  "Ethi",
  "Syrc",
  "Thaa",
] as const;
const SCRIPT_TESTS = SCRIPT_CODES.map((c) => [c, new RegExp(`^\\p{Script=${c}}$`, "u")] as const);
const NAMES = new Intl.DisplayNames(["en"], { type: "script" });

/** The scripts a language is written in by default (`ta` is Tamil, `ja` Han, kana), as ISO 15924 codes; none when unknown. */
function defaultScripts(lang: string): readonly string[] {
  let script: string | undefined;
  try {
    script = new Intl.Locale(lang).maximize().script;
  } catch {
    return [];
  }
  switch (script) {
    case undefined:
      return [];
    case "Hans":
    case "Hant":
      return ["Hani"];
    case "Jpan":
      return ["Hani", "Hira", "Kana"];
    case "Kore":
      return ["Hang", "Hani"];
    default:
      return [script];
  }
}

/**
 * Keeps the runs whose declared language agrees with the script of their text. Word's default proofing language is
 * often `en-US` even for Tamil typed in a draft: a claim that contradicts the text's script is not followed (the run
 * is routed as a span with no language, by script), and the ignored runs are counted per script and language. A run
 * whose language has no known script, or with no letter, is kept.
 */
export function trustRuns(
  text: string,
  runs: readonly LanguageRun[],
): { runs: LanguageRun[]; ignored: IgnoredLanguage[] } {
  const kept: LanguageRun[] = [];
  const counts = new Map<string, IgnoredLanguage>();
  const wanted = new Map<string, readonly string[]>();
  for (const run of runs) {
    let scripts = wanted.get(run.lang);
    if (!scripts) {
      scripts = defaultScripts(run.lang);
      wanted.set(run.lang, scripts);
    }
    if (scripts.length === 0) {
      kept.push(run);
      continue;
    }
    const seen = new Map<string, number>();
    let letters = 0;
    for (const ch of text.slice(run.start, run.end)) {
      if (!/\p{L}/u.test(ch)) continue;
      letters++;
      const hit = SCRIPT_TESTS.find(([, re]) => re.test(ch));
      if (hit) seen.set(hit[0], (seen.get(hit[0]) ?? 0) + 1);
    }
    const agree = scripts.reduce((n, c) => n + (seen.get(c) ?? 0), 0);
    if (letters === 0 || agree * 2 >= letters) {
      kept.push(run);
      continue;
    }
    const top = [...seen.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (top === undefined) {
      kept.push(run);
      continue;
    }
    const script = NAMES.of(top) ?? top;
    const key = `${script}|${run.lang}`;
    const c = counts.get(key);
    counts.set(key, { script, lang: run.lang, count: (c?.count ?? 0) + 1 });
  }
  return { runs: kept, ignored: [...counts.values()] };
}

/**
 * The spans of an extraction cut at the edges of the declared language runs, each piece with its `languages` (the
 * rest of a span no run covers keeps none). A piece of only white space is dropped. Offsets are those of `raw`.
 */
export function applyLanguageRuns(spans: readonly Span[], runs: readonly LanguageRun[]): Span[] {
  const out: Span[] = [];
  let r = 0;
  for (const span of spans) {
    const [from, to] = span.raw;
    while (r < runs.length && (runs[r] as LanguageRun).end <= from) r++;
    if (r >= runs.length || (runs[r] as LanguageRun).start >= to) {
      out.push(span);
      continue;
    }
    let at = from;
    const piece = (a: number, b: number, lang?: string) => {
      const text = span.text.slice(a - from, b - from);
      if (text.trim() === "") return;
      out.push({
        text,
        raw: [a, b],
        map: identityMap(a, b - a),
        ...(span.role ? { role: span.role } : {}),
        ...(lang ? { languages: [lang] } : span.languages ? { languages: span.languages } : {}),
      });
    };
    for (let i = r; i < runs.length && (runs[i] as LanguageRun).start < to; i++) {
      const run = runs[i] as LanguageRun;
      const a = Math.max(run.start, from);
      const b = Math.min(run.end, to);
      if (b <= a) continue;
      if (a > at) piece(at, a);
      piece(a, b, run.lang);
      at = b;
    }
    if (at < to) piece(at, to);
  }
  return out;
}

/** One span per non-empty line (a paragraph); the text is already decoded, so the map is the identity. */
export const officeTextExtractor: Extractor = {
  id: "office",
  kinds: ["docx", "odt"],
  extract(raw) {
    const spans: Span[] = [];
    let at = 0;
    for (const line of raw.split("\n")) {
      const lead = line.length - line.trimStart().length;
      const text = line.trim();
      if (text !== "") {
        const start = at + lead;
        spans.push({
          text,
          raw: [start, start + text.length],
          map: identityMap(start, text.length),
        });
      }
      at += line.length + 1;
    }
    return { spans, diagnostics: [] };
  },
};

type Kind = "docx" | "odt";

/** The paragraphs of a document's bytes, one string each, no newline inside. */
export async function officeParagraphs(kind: Kind, bytes: Uint8Array): Promise<string[]> {
  return (await officeText(kind, bytes)).paragraphs;
}

/** The paragraphs of a document's bytes and the languages it declares for them. */
export async function officeText(kind: Kind, bytes: Uint8Array): Promise<OfficeText> {
  const part = kind === "docx" ? "word/document.xml" : "content.xml";
  const styles = kind === "docx" ? "word/styles.xml" : "styles.xml";
  const parts = await readParts(
    bytes,
    kind === "docx" ? [part, styles] : [part, styles, "META-INF/manifest.xml"],
  );
  if (kind === "odt" && parts.get("META-INF/manifest.xml")?.includes("encryption-data")) {
    throw new OfficeRefused("it is password protected: Vern cannot read it");
  }
  const xml = parts.get(part);
  if (xml === undefined) {
    throw new OfficeRefused(
      `it has no ${part}, so it is not a ${kind === "docx" ? "Word" : "OpenDocument text"} document`,
    );
  }
  return paragraphsOf(kind, xml, parts.get(styles));
}

/** Opens the zip from memory and reads the named parts, within the limits; nothing is written anywhere. */
function readParts(bytes: Uint8Array, names: string[]): Promise<Map<string, string>> {
  return new Promise((ok, fail) => {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // Our own count of the unpacked bytes is the guard, so yauzl's size check does not answer first as "damaged".
    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: false }, (err, zip) => {
      if (err || !zip) {
        // A password-protected Word file is not a zip at all (it is an encrypted container).
        return fail(
          new OfficeRefused("it is not a zip of a document: password protected or damaged"),
        );
      }
      const found = new Map<string, string>();
      let total = 0;
      let done = false;
      const finish = (e?: Error) => {
        if (done) return;
        done = true;
        zip.close();
        if (e) fail(e);
        else ok(found);
      };
      if (zip.entryCount > OFFICE_LIMITS.maxEntries) {
        return finish(
          new OfficeRefused(
            `it has ${zip.entryCount} parts, over the limit of ${OFFICE_LIMITS.maxEntries}`,
          ),
        );
      }
      zip.on("error", () => finish(new OfficeRefused("it is damaged")));
      zip.on("end", () => finish());
      zip.on("entry", (entry: yauzl.Entry) => {
        // yauzl refuses `..`, absolute and backslash names; no entry is ever written to disk here.
        if (!names.includes(entry.fileName)) return zip.readEntry();
        if (entry.isEncrypted())
          return finish(new OfficeRefused("it is password protected: Vern cannot read it"));
        if (
          entry.uncompressedSize > OFFICE_LIMITS.maxPartBytes ||
          total + entry.uncompressedSize > OFFICE_LIMITS.maxTotalBytes
        ) {
          return finish(new OfficeRefused(TOO_LARGE));
        }
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return finish(new OfficeRefused("it is damaged"));
          const chunks: Buffer[] = [];
          let size = 0;
          stream.on("data", (c: Buffer) => {
            size += c.length;
            total += c.length;
            // The directory's size can lie: count what really comes out.
            if (size > OFFICE_LIMITS.maxPartBytes || total > OFFICE_LIMITS.maxTotalBytes) {
              stream.destroy();
              finish(new OfficeRefused(TOO_LARGE));
              return;
            }
            chunks.push(c);
          });
          stream.on("error", () => finish(new OfficeRefused("it is damaged")));
          stream.on("end", () => {
            found.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

interface Names {
  paragraph: (n: string) => boolean;
  /** Elements whose whole subtree is not text of the document. */
  skip: (n: string) => boolean;
  text: (n: string) => boolean;
  tab: (n: string) => boolean;
  brk: (n: string) => boolean;
}

const DOCX: Names = {
  paragraph: (n) => n === "w:p",
  // mc:Fallback repeats a text box's Choice; deleted text, field codes and comment/footnote references are not prose.
  // Paragraph, run and section properties hold tab stops and the like, not text.
  skip: (n) =>
    n === "mc:Fallback" ||
    n === "w:del" ||
    n === "w:instrText" ||
    n === "w:delText" ||
    n === "w:pPr" ||
    n === "w:moveFrom" ||
    n === "w:sectPr",
  text: (n) => n === "w:t",
  tab: (n) => n === "w:tab",
  brk: (n) => n === "w:br" || n === "w:cr",
};

const ODT: Names = {
  paragraph: (n) => n === "text:p" || n === "text:h",
  skip: (n) =>
    n === "text:note" ||
    n === "text:tracked-changes" ||
    n === "office:annotation" ||
    n === "office:annotation-end",
  text: () => false,
  tab: (n) => n === "text:tab",
  brk: (n) => n === "text:line-break",
};

/** Deeper than this is not a document: refused, so a part of millions of open tags cannot grow the stacks. */
const MAX_DEPTH = 1000;

const attrOff = (v: string | undefined) => v === "0" || v === "false" || v === "off";

/** Which of a document's three language settings a text's script uses. */
type Slot = "val" | "eastAsia" | "bidi";
type Slots = Partial<Record<Slot, string>>;

const EAST_ASIAN =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]$/u;
// What Word and LibreOffice call complex scripts: right to left, and the Indic, Thai, Khmer and similar scripts.
const COMPLEX =
  /^[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Thai}\p{Script=Lao}\p{Script=Tibetan}\p{Script=Myanmar}\p{Script=Khmer}]$/u;

/**
 * `text` cut into stretches by the setting each letter's script uses; what is not a letter (digits, spaces, marks)
 * stays with the letters before it (the first stretch takes the leading ones). Empty when there is no letter.
 */
function scriptStretches(text: string): { start: number; end: number; slot: Slot }[] {
  const out: { start: number; end: number; slot: Slot }[] = [];
  let at = 0;
  for (const ch of text) {
    const next = at + ch.length;
    if (/\p{L}/u.test(ch)) {
      const slot: Slot = COMPLEX.test(ch) ? "bidi" : EAST_ASIAN.test(ch) ? "eastAsia" : "val";
      const last = out[out.length - 1];
      if (last && last.slot === slot) last.end = next;
      else out.push({ start: last ? at : 0, end: next, slot });
      if (last && last.slot !== slot) last.end = at;
    } else if (out.length > 0) (out[out.length - 1] as { end: number }).end = next;
    at = next;
  }
  return out;
}

/** A tag a document gives for no language (`zxx`, `none`, empty) is not a language. */
const realTag = (t: string | undefined): string | undefined =>
  t === undefined || t === "" || /^(zxx|none|und)$/i.test(t) ? undefined : t;

/** The styles of a document: each style's own languages and its parent, and the languages of the defaults. */
interface StyleTable {
  styles: Map<string, { parent?: string; lang: Slots }>;
  defaults: Slots;
}

const newTable = (): StyleTable => ({ styles: new Map(), defaults: {} });

/** `id`, its parent, and so on up; stops at a loop. */
function* chainOf(table: StyleTable, id: string | undefined): Generator<Slots> {
  const seen = new Set<string>();
  while (id !== undefined && !seen.has(id)) {
    seen.add(id);
    const st = table.styles.get(id);
    if (!st) return;
    yield st.lang;
    id = st.parent;
  }
}

/** The tag for `slot`: the first of these (each style with its parents) that sets it, then the defaults. */
function resolveSlot(
  table: StyleTable,
  slot: Slot,
  direct: Slots | undefined,
  styleIds: (string | undefined)[],
): string | undefined {
  const own = realTag(direct?.[slot]);
  if (own !== undefined) return own;
  for (const id of styleIds)
    for (const lang of chainOf(table, id)) {
      const t = realTag(lang[slot]);
      if (t !== undefined) return t;
    }
  return realTag(table.defaults[slot]);
}

/** The tag of `slot`, or the Latin one when that setting is not given for a complex or East Asian script. */
function tagFor(
  table: StyleTable,
  slot: Slot,
  direct: Slots | undefined,
  styleIds: (string | undefined)[],
): string | undefined {
  return (
    resolveSlot(table, slot, direct, styleIds) ??
    (slot === "val" ? undefined : resolveSlot(table, "val", direct, styleIds))
  );
}

/** `w:styles` of a .docx: `w:docDefaults` and each `w:style`'s `w:basedOn` and `w:lang`. */
function docxStyles(xml: string | undefined): StyleTable {
  const table = newTable();
  if (xml === undefined) return table;
  const path: string[] = [];
  let id: string | undefined;
  const parser = new SaxesParser({ xmlns: false, fileName: "styles" });
  parser.on("error", () => {});
  parser.on("opentag", (tag) => {
    const n = tag.name;
    const parent = path[path.length - 1];
    const grand = path[path.length - 2];
    path.push(n);
    if (n === "w:style") {
      id = tag.attributes["w:styleId"];
      if (id !== undefined && !table.styles.has(id)) table.styles.set(id, { lang: {} });
    } else if (n === "w:basedOn" && parent === "w:style" && id !== undefined) {
      const st = table.styles.get(id);
      const v = tag.attributes["w:val"];
      if (st && v) st.parent = v;
    } else if (n === "w:lang" && parent === "w:rPr") {
      const slots = langAttrs(tag.attributes);
      if (grand === "w:style" && id !== undefined) {
        const st = table.styles.get(id);
        if (st) Object.assign(st.lang, slots);
      } else if (grand === "w:rPrDefault") Object.assign(table.defaults, slots);
    }
  });
  parser.on("closetag", (tag) => {
    path.pop();
    if (tag.name === "w:style") id = undefined;
  });
  try {
    parser.write(xml).close();
  } catch {
    // A document's languages are a bonus: damaged styles leave the defaults, never refuse the draft.
  }
  return table;
}

function langAttrs(a: Record<string, string>): Slots {
  const out: Slots = {};
  if (a["w:val"] !== undefined) out.val = a["w:val"];
  if (a["w:eastAsia"] !== undefined) out.eastAsia = a["w:eastAsia"];
  if (a["w:bidi"] !== undefined) out.bidi = a["w:bidi"];
  return out;
}

/** The language of an ODF `style:text-properties`: `fo:language` and `fo:country`, and the asian and complex pairs. */
function odfLang(a: Record<string, string>): Slots {
  const pair = (l: string | undefined, c: string | undefined) => {
    const lang = realTag(l);
    if (lang === undefined) return undefined;
    const country = realTag(c);
    return country ? `${lang}-${country}` : lang;
  };
  const out: Slots = {};
  const v = pair(a["fo:language"], a["fo:country"]);
  const e = pair(a["style:language-asian"], a["style:country-asian"]);
  const b = pair(a["style:language-complex"], a["style:country-complex"]);
  if (v) out.val = v;
  if (e) out.eastAsia = e;
  if (b) out.bidi = b;
  return out;
}

/** Reads the `style:style` and `style:default-style` elements as the XML of an .odt goes by (`styles.xml`, then `content.xml`). */
class OdfStyles {
  readonly table = newTable();
  hidden = new Set<string>();
  private name: string | undefined;
  private isDefault = false;

  open(tag: { name: string; attributes: Record<string, string> }): void {
    const n = tag.name;
    const a = tag.attributes;
    if (n === "style:style") {
      this.name = a["style:name"];
      this.isDefault = false;
      if (this.name !== undefined) {
        const parent = a["style:parent-style-name"];
        this.table.styles.set(this.name, { ...(parent ? { parent } : {}), lang: {} });
      }
    } else if (n === "style:default-style") {
      this.name = undefined;
      this.isDefault = a["style:family"] === "paragraph";
    } else if (n === "style:text-properties" || n === "style:paragraph-properties") {
      if (this.name !== undefined && a["text:display"] === "none") this.hidden.add(this.name);
      if (n === "style:text-properties") {
        if (this.name !== undefined)
          Object.assign(this.table.styles.get(this.name)?.lang ?? {}, odfLang(a));
        else if (this.isDefault) Object.assign(this.table.defaults, odfLang(a));
      }
    }
  }

  close(name: string): void {
    if (name === "style:style") this.name = undefined;
    else if (name === "style:default-style") this.isDefault = false;
  }
}

function odfStyles(xml: string | undefined, into: OdfStyles): void {
  if (xml === undefined) return;
  const parser = new SaxesParser({ xmlns: false, fileName: "styles" });
  parser.on("error", () => {});
  parser.on("opentag", (tag) => into.open(tag));
  parser.on("closetag", (tag) => into.close(tag.name));
  try {
    parser.write(xml).close();
  } catch {
    // Languages are a bonus: damaged styles leave what was read.
  }
}

/** Open paragraph: its text so far, its docx style, the runs of its text that declare a language, a docx run in progress. */
interface Para {
  text: string;
  style?: string;
  runs: LanguageRun[];
  run?: { text: string; hidden: boolean; style?: string; lang: Slots };
}

/**
 * Walks the XML once; a paragraph is what lies between its open and close tags (a paragraph inside another, in a text
 * box or frame, is emitted when it closes, so before the one around it). Hidden text (`w:vanish`, an ODF style or
 * element with `text:display="none"`) is not read. Malformed XML, or nesting past `MAX_DEPTH`, refuses the file: a
 * partial read would shift every paragraph number after the damage. `stylesXml` is the document's styles part: its
 * damage only costs the languages.
 */
function paragraphsOf(kind: Kind, xml: string, stylesXml?: string): OfficeText {
  const names = kind === "docx" ? DOCX : ODT;
  const out: string[] = [];
  const languageRuns: LanguageRun[] = [];
  /** Length of the lines emitted so far, each with its newline: where the next line starts in the joined text. */
  let outLen = 0;
  const stack: Para[] = [];
  let skip = 0;
  let depth = 0;
  let inText = false;
  let damaged = false;
  const path: string[] = [];
  // odt: named styles first, then the automatic styles that come before the body (and the hidden ones among them).
  const odf = new OdfStyles();
  if (kind === "odt") odfStyles(stylesXml, odf);
  const docxTable = kind === "docx" ? docxStyles(stylesXml) : newTable();
  const table = kind === "docx" ? docxTable : odf.table;
  /** odt: the styles of the text:span elements open around the text, innermost last. */
  const spans: (string | undefined)[] = [];
  /** Notes the language of `text`, which now stands at `base` in the paragraph, script by script. */
  const noteText = (
    top: Para,
    base: number,
    text: string,
    direct: Slots | undefined,
    styleIds: (string | undefined)[],
  ) => {
    for (const st of scriptStretches(text)) {
      const lang = tagFor(table, st.slot, direct, styleIds);
      if (lang === undefined) continue;
      const start = base + st.start;
      const end = base + st.end;
      const prev = top.runs[top.runs.length - 1];
      if (prev && prev.end === start && prev.lang === lang)
        top.runs[top.runs.length - 1] = { ...prev, end };
      else top.runs.push({ start, end, lang });
    }
  };
  const add = (t: string) => {
    const top = stack[stack.length - 1];
    if (!top) return;
    // One paragraph is one line: any line end inside it is a space (one for one, so the runs' offsets hold).
    const clean = t.replace(/[\r\n\u2028\u2029]/g, " ");
    if (top.run) top.run.text += clean;
    else {
      const start = top.text.length;
      top.text += clean;
      if (kind === "odt")
        noteText(top, start, clean, undefined, [...[...spans].reverse(), top.style]);
    }
  };
  const emit = (line: string, p?: Para) => {
    if (p)
      for (const r of p.runs)
        languageRuns.push({ ...r, start: r.start + outLen, end: r.end + outLen });
    out.push(line);
    outLen += line.length + 1;
  };
  const parser = new SaxesParser({ xmlns: false, fileName: kind });
  parser.on("error", () => {
    damaged = true;
  });
  parser.on("opentag", (tag) => {
    const n = tag.name;
    if (++depth > MAX_DEPTH)
      throw new OfficeRefused(`it is nested more than ${MAX_DEPTH} levels deep`);
    const parent = path[path.length - 1];
    path.push(n);
    if (kind === "odt") odf.open(tag);
    // A paragraph's style is in its `w:pPr`, which is skipped as text: it is the one child read.
    if (kind === "docx" && n === "w:pStyle" && skip === 1 && parent === "w:pPr") {
      const top = stack[stack.length - 1];
      if (top) top.style = tag.attributes["w:val"];
      if (!tag.isSelfClosing) skip++;
      return;
    }
    if (skip > 0 || names.skip(n)) {
      if (!tag.isSelfClosing) skip++;
      return;
    }
    if (kind === "odt") {
      const style = tag.attributes["text:style-name"];
      if (
        tag.attributes["text:display"] === "none" ||
        (style !== undefined && odf.hidden.has(style))
      ) {
        // A hidden paragraph stays a (blank) line, so the paragraph numbers are the document's.
        if (names.paragraph(n)) emit("");
        if (!tag.isSelfClosing) skip++;
        return;
      }
      if (n === "text:span") spans.push(style);
    }
    if (names.paragraph(n)) {
      stack.push({
        text: "",
        runs: [],
        ...(kind === "odt" ? { style: tag.attributes["text:style-name"] } : {}),
      });
    } else if (kind === "docx" && n === "w:r") {
      const top = stack[stack.length - 1];
      if (top) top.run = { text: "", hidden: false, lang: {} };
    } else if (kind === "docx" && n === "w:vanish") {
      const run = stack[stack.length - 1]?.run;
      if (run && !attrOff(tag.attributes["w:val"])) run.hidden = true;
    } else if (kind === "docx" && n === "w:rStyle" && parent === "w:rPr") {
      const run = stack[stack.length - 1]?.run;
      if (run) run.style = tag.attributes["w:val"];
    } else if (kind === "docx" && n === "w:lang" && parent === "w:rPr") {
      const run = stack[stack.length - 1]?.run;
      if (run) run.lang = langAttrs(tag.attributes);
    } else if (stack.length > 0) {
      if (names.tab(n)) add("\t");
      else if (names.brk(n)) add(" ");
      else if (kind === "odt" && n === "text:s") {
        const c = Number(tag.attributes["text:c"] ?? 1);
        add(" ".repeat(Number.isFinite(c) ? Math.min(Math.max(c, 1), 1000) : 1));
      } else if (kind === "docx" && n === "w:noBreakHyphen") add("-");
    }
    if (names.text(n)) inText = true;
  });
  parser.on("text", (t) => {
    if (skip > 0 || stack.length === 0) return;
    if (kind === "docx" && !inText) return;
    add(t);
  });
  parser.on("closetag", (tag) => {
    const n = tag.name;
    depth--;
    path.pop();
    if (kind === "odt") odf.close(n);
    if (skip > 0) {
      if (!tag.isSelfClosing) skip--;
      return;
    }
    if (names.skip(n)) return;
    if (names.text(n)) inText = false;
    if (kind === "odt" && n === "text:span") spans.pop();
    const top = stack[stack.length - 1];
    if (kind === "docx" && n === "w:r" && top?.run) {
      if (!top.run.hidden) {
        const start = top.text.length;
        top.text += top.run.text;
        noteText(top, start, top.run.text, top.run.lang, [top.run.style, top.style]);
      }
      top.run = undefined;
    }
    if (names.paragraph(n)) {
      const p = stack.pop();
      if (p !== undefined) emit(p.text, p);
    }
  });
  try {
    parser.write(xml).close();
  } catch (e) {
    if (e instanceof OfficeRefused) throw e;
    damaged = true;
  }
  if (damaged) throw new OfficeRefused("its text is damaged (the XML is malformed)");
  return { paragraphs: out, languageRuns };
}
