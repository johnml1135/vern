// The canonical writer: blocks to fwmd text (spec "Escapes", "Canonical order", "The five forms").

import { CLASSES, isBare } from "./attributes.ts";
import { codePoints, hex, isInvisible, isLetterOrDigit, isLoneSurrogate, isMark } from "./chars.ts";
import { writeFence } from "./fences.ts";
import { glossOpen, writeTierLine } from "./gloss.ts";
import { GUIDE_EXTENSION } from "./guide-file.ts";
import { itemsOf } from "./items.ts";
import { classifyDestination, findByGuid, parseSilfwQuery } from "./links.ts";
import type {
  Block,
  Cell,
  FrontMatter,
  FwmdDocument,
  GlossBlock,
  Item,
  ItemSource,
  LinkData,
  Project,
  Props,
  Run,
  SourceMap,
  WriteOptions,
} from "./model.ts";
import { findWritingSystem, projectTag } from "./model.ts";
import { fromParagraphs, type StyleNames, styleNames, toParagraphs } from "./paragraphs.ts";

interface Ctx {
  /** The tag `.a` stands for ("" when none is declared). */
  analysis: string;
  /** The tag `.v` stands for ("" when none is declared). */
  vernacular: string;
  /** The language of unmarked text here: "" at the top, the `lang` of the enclosing div inside one. */
  implicit: string;
  project: Project | undefined;
  opts: WriteOptions;
  /** The source of the blocks an edited block came from, so its unchanged runs are copied (#325). */
  patch?: PatchSource;
}

const _isPlainRun = (r: Run) =>
  !r.props &&
  !r.link &&
  r.objData === undefined &&
  r.picture === undefined &&
  r.newPicture === undefined;
const sameProps = (a: Props | undefined, b: Props | undefined) => {
  const ka = Object.keys(a ?? {});
  const kb = Object.keys(b ?? {});
  return ka.length === kb.length && ka.every((k) => a?.[k] === b?.[k]);
};

const sameList = (a: string[] | undefined, b: string[] | undefined) =>
  (a ?? []).join("\u0000") === (b ?? []).join("\u0000");

function mergeRuns(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    const last = out.at(-1);
    if (
      last &&
      last.ws === r.ws &&
      last.via === r.via &&
      last.dir === r.dir &&
      sameList(last.extraAttrs, r.extraAttrs) &&
      sameProps(last.props, r.props) &&
      !last.link &&
      !r.link &&
      last.objData === undefined &&
      r.objData === undefined &&
      last.picture === undefined &&
      r.picture === undefined &&
      last.newPicture === undefined &&
      r.newPicture === undefined
    ) {
      last.text += r.text;
    } else out.push({ ...r });
  }
  return out.filter(
    (r) =>
      r.text !== "" ||
      r.picture !== undefined ||
      r.newPicture !== undefined ||
      r.objData !== undefined,
  );
}

const ref = (cp: number) => `&#x${hex(cp)};`;

// ---- values ----

// biome-ignore lint/suspicious/noControlCharactersInRegex: the format names control characters
const NEEDS_HEX = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff\ufffe\uffff\u2028\u2029]/;
const hexUnits = (s: string) =>
  Array.from({ length: s.length }, (_, i) =>
    s.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0"),
  ).join("");

const CHAR_REF = /^&(#[xX][0-9A-Fa-f]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/;

function quoteValue(v: string, table = false): string {
  let out = "";
  const cps = codePoints(v);
  let consumed = 0;
  cps.forEach((ch, i) => {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "&") out += CHAR_REF.test(v.slice(consumed)) ? "&amp;" : "&";
    else if (ch === "|" && table) out += "\\|";
    else if (
      code < 0x20 ||
      code === 0x7f ||
      (code >= 0x80 && code <= 0x9f) ||
      code === 0xa0 ||
      code === 0x2028 ||
      code === 0x2029 ||
      isInvisible(ch) ||
      (i === 0 && /\s/.test(ch))
    ) {
      out += ref(code);
    } else out += ch;
    consumed += ch.length;
  });
  return `"${out}"`;
}

const value = (v: string, table = false) => (isBare(v) ? v : quoteValue(v, table));

// ---- attribute assembly ----

interface Attrs {
  classes: Set<string>;
  lang?: string;
  dir?: string;
  /** Attributes nobody defines, written back as they were read. */
  extra?: string[];
  customStyle?: string;
  guid?: string;
  tool?: string;
  url?: string;
  props: Props;
}

function renderAttrs(a: Attrs, table = false): string {
  const parts: string[] = [];
  for (const c of CLASSES) if (a.classes.has(c)) parts.push(`.${c}`);
  if (a.lang !== undefined) parts.push(`lang=${value(a.lang, table)}`);
  if (a.dir !== undefined) parts.push(`dir=${a.dir}`);
  if (a.customStyle !== undefined) parts.push(`custom-style=${value(a.customStyle, table)}`);
  if (a.guid !== undefined) parts.push(`guid=${a.guid}`);
  if (a.tool !== undefined) parts.push(`tool=${value(a.tool, table)}`);
  if (a.url !== undefined) parts.push(`url=${value(a.url, table)}`);
  const keys = Object.keys(a.props);
  const named = keys
    .filter((k) => !/^[ps]\d+$/.test(k))
    .sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase(), "en") || (x < y ? -1 : 1));
  const nums = (re: RegExp) =>
    keys
      .filter((k) => re.test(k))
      .sort((x, y) => Number.parseInt(x.slice(1), 10) - Number.parseInt(y.slice(1), 10));
  for (const k of named) parts.push(`${k}=${value(a.props[k] ?? "", table)}`);
  for (const k of nums(/^p\d+$/)) parts.push(`${k}=${value(a.props[k] ?? "", table)}`);
  for (const k of nums(/^s\d+$/)) {
    const v = a.props[k] ?? "";
    parts.push(NEEDS_HEX.test(v) ? `${k}x=${hexUnits(v)}` : `${k}=${value(v, table)}`);
  }
  parts.push(...(a.extra ?? []));
  return parts.length === 0 ? "" : `{${parts.join(" ")}}`;
}

const sameTag = (a: string, b: string) => a !== "" && a.toLowerCase() === b.toLowerCase();

/** How a language is written (FWMD R-L1-3): `.v` or `.a` when it is the declared one, else `lang=`; nothing when it is implicit. */
function markLanguage(ws: string, c: Ctx, a: Attrs, via?: "v" | "a"): void {
  if (ws === "" || ws === c.implicit) return;
  if (via === "v" && sameTag(ws, c.vernacular)) a.classes.add("v");
  else if (via === "a" && sameTag(ws, c.analysis)) a.classes.add("a");
  else a.lang = ws;
}

/** Paragraph properties and language (a div's attributes). */
function divAttrs(
  b: {
    style: string;
    props: Props;
    lang?: string;
    via?: "v" | "a";
    dir?: string;
    extraAttrs?: string[];
  },
  c: Ctx,
): string {
  const a: Attrs = { classes: new Set(), props: { ...b.props } };
  if (b.style !== "Normal") a.customStyle = b.style;
  if (b.lang !== undefined) markLanguage(b.lang, { ...c, implicit: "" }, a, b.via);
  if (b.dir) a.dir = b.dir;
  if (b.extraAttrs) a.extra = b.extraAttrs;
  return renderAttrs(a);
}

// ---- links ----

const _unreserved = /[A-Za-z0-9\-_.!*()]/;
const pctEncode = (s: string) =>
  encodeURIComponent(s)
    .replace(/[~']/g, (ch) => `%${ch.charCodeAt(0).toString(16)}`)
    .replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());

function silfwUrl(l: LinkData, tool: string | undefined): string {
  const q = `database=${l.database ?? "this$"}&tool=${tool ?? ""}&guid=${l.guid ?? ""}&tag=${l.tag ?? ""}`;
  return `silfw://localhost/link?${pctEncode(q)}`;
}

const relativePath = (base: string, target: string) => {
  const b = base.split("/").filter(Boolean).slice(0, -1);
  const t = target.split("/").filter(Boolean);
  let i = 0;
  while (i < b.length && i < t.length - 1 && b[i] === t[i]) i++;
  return `${"../".repeat(b.length - i)}${t.slice(i).join("/")}${GUIDE_EXTENSION}`;
};

function destination(d: string, table: boolean): string {
  let s = d;
  const needsAngle = /[\s]/.test(s) || !balanced(s);
  if (table) s = s.replace(/\|/g, "\\|");
  return needsAngle ? `<${s}>` : s;
}
function balanced(s: string): boolean {
  let n = 0;
  for (const c of s) {
    if (c === "(") n++;
    else if (c === ")" && --n < 0) return false;
  }
  return n === 0;
}

interface LinkOut {
  dest: string;
  attrs: Partial<Attrs>;
  classes: string[];
}

/** A segment of dots only is a step in a relative path, so it carries eight GUID digits. */
const safePath = (path: string, guid: string | undefined) =>
  path
    .split("/")
    .map((seg) => (/^\.+$/.test(seg) && guid ? `${seg}(${guid.slice(0, 8)})` : seg))
    .join("/");

/** An external address that Pandoc would read as something else, trim or change goes to url=. */
function oddAddress(url: string, c: Ctx): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the format names control characters
  const control = /[<>\\\u0000-\u001f\u007f]/;
  if (url === "" || /^\s|\s$/.test(url) || control.test(url)) return true;
  return classifyDestination(url, c.opts.projectName).form !== "external";
}

function writeLink(run: Run, c: Ctx): LinkOut {
  const opts = c.opts;
  const classes: string[] = [];
  if (!run.link) {
    const url = (run.objData ?? "").slice(1);
    const odd = oddAddress(url, c);
    return { dest: odd ? "<>" : url, attrs: odd ? { url } : {}, classes };
  }
  const l = run.link;
  const stored = l.url ? parseSilfwQuery(l.url) : undefined;
  const guid = l.guid ?? stored?.guid;
  const database = l.database ?? stored?.database;
  const tool = l.tool ?? stored?.tool;
  const obj = guid ? findByGuid(c.project, guid) : undefined;
  const attrs: Partial<Attrs> = {};
  if (obj?.example) classes.push("example");
  if (obj?.name !== undefined && obj.name.normalize("NFC") === run.text.normalize("NFC"))
    classes.push("name");
  if (obj?.deleted) classes.push("broken");
  const path = obj?.deleted || database ? undefined : obj?.path?.normalize("NFC");
  const frag = l.tag ? `#${l.tag}` : "";
  const toolAttr =
    !obj || obj.tool === undefined
      ? tool
      : tool !== undefined && obj.tool !== tool
        ? tool
        : undefined;
  let form = opts.linkForm ?? "A";
  if (database && form !== "D") form = "E";
  if (!path && (form === "A" || form === "B")) form = "E";
  if (form === "D" && !opts.projectName && !database) form = "E";
  if (form === "B" && !opts.linkBase) form = "A";
  let dest: string;
  switch (form) {
    case "B":
      dest = relativePath(opts.linkBase ?? "", safePath(path ?? "", guid)) + frag;
      attrs.guid = guid;
      break;
    case "C":
      dest = silfwUrl({ ...l, guid }, tool ?? obj?.tool);
      break;
    case "D":
      dest = `motif://projects/${database ?? opts.projectName}${safePath(path ?? `/objects/${guid}`, guid)}?guid=${guid}${frag}`;
      break;
    case "E":
      dest = `/objects/${guid}${frag}`;
      break;
    default:
      dest = `${safePath(path ?? "", guid)}${frag}`;
      attrs.guid = guid;
  }
  if (form !== "C" && !database && toolAttr) attrs.tool = toolAttr;
  if (database) attrs.url = l.url ?? silfwUrl({ ...l, database }, tool);
  else if (l.url && form !== "C") attrs.url = l.url;
  return { dest, attrs, classes };
}

// ---- inline ----

interface InlineEnv {
  table: boolean;
  /** The text of the whole paragraph, for counts. */
  counts: { dollar: number; caret: number; tilde: number };
}

type Form = "bare" | "star" | "span" | "link" | "picture" | "nul";

function guidBytes(guid: string): string {
  const h = guid.replace(/-/g, "");
  const b: number[] = [];
  for (let i = 0; i < 32; i += 2) b.push(Number.parseInt(h.slice(i, i + 2), 16));
  // Guid.ToByteArray(): the first three groups are little-endian.
  const order = [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15];
  const bytes = order.map((i) => b[i] ?? 0);
  let s = "\u0008";
  for (let i = 0; i < 16; i += 2)
    s += String.fromCharCode((bytes[i] ?? 0) | ((bytes[i + 1] ?? 0) << 8));
  return s;
}

const EMOJI = /\p{Extended_Pictographic}/u;

interface EscapeEnv {
  span: boolean;
  /** The run starts or ends the paragraph (or cell). */
  first: boolean;
  last: boolean;
  /** The text that comes next is the start of a span (a `[`). */
  nextBracket: boolean;
  force: Set<number>;
  table: boolean;
  counts: InlineEnv["counts"];
}

function escapeText(text: string, e: EscapeEnv): string {
  const cps = codePoints(text);
  // bracket analysis over code-unit-free indices
  const bracketEsc = new Set<number>();
  const stack: number[] = [];
  const pairs: [number, number][] = [];
  cps.forEach((ch, i) => {
    if (ch === "[") stack.push(i);
    else if (ch === "]") {
      const o = stack.pop();
      if (o === undefined) bracketEsc.add(i);
      else pairs.push([o, i]);
    }
  });
  for (const o of stack) bracketEsc.add(o);
  for (const [o, c] of pairs) {
    const after = c + 1 < cps.length ? cps[c + 1] : e.nextBracket ? "[" : e.span ? "]" : "";
    const depth = pairs.filter(([a, b]) => a < o && b > c).length + 1;
    if (after === "(" || after === "[" || after === "{" || depth > 8) {
      bracketEsc.add(o);
      bracketEsc.add(c);
    }
  }
  let out = "";
  let offset = 0;
  for (let i = 0; i < cps.length; i++) {
    const ch = cps[i] as string;
    const prev = i > 0 ? (cps[i - 1] as string) : e.span ? "[" : "";
    const next = i + 1 < cps.length ? (cps[i + 1] as string) : e.nextBracket ? "[" : "";
    const code = ch.codePointAt(0) ?? 0;
    const edgeStart = i === 0 && (e.first || e.span);
    const edgeEnd = i === cps.length - 1 && (e.last || e.span);
    let piece: string;
    switch (ch) {
      case "\\":
      case "`":
      case "*":
        piece = `\\${ch}`;
        break;
      case "_":
        piece = isLetterOrDigit(prev) && isLetterOrDigit(next) ? ch : "\\_";
        break;
      case "<":
        piece = /^[A-Za-z/!?]$/.test(next) ? "\\<" : ch;
        break;
      case "&":
        piece = CHAR_REF.test(cps.slice(i).join("")) ? "\\&" : ch;
        break;
      case "$":
        piece = e.counts.dollar >= 2 ? "\\$" : ch;
        break;
      case "^":
        piece = e.counts.caret >= 2 || next === "[" || prev === "[" ? "\\^" : ch;
        break;
      case "~":
        piece = e.counts.tilde >= 2 ? "\\~" : ch;
        break;
      case "@":
        piece = isLetterOrDigit(prev) ? ch : "\\@";
        break;
      case "[":
      case "]":
        piece = bracketEsc.has(i) ? `\\${ch}` : ch;
        break;
      case "!":
        piece = next === "[" ? "\\!" : ch;
        break;
      case "|":
        piece = e.table ? "\\|" : ch;
        break;
      case "\n":
        // The reader folds a line feed into a space, so no spelling of it reads back as itself in a cell.
        if (e.table)
          throw new Error("A table cell cannot hold a line feed: the reader reads it as a space.");
        piece = ref(code);
        break;
      case " ":
        piece =
          edgeStart ||
          edgeEnd ||
          prev === " " ||
          next === " " ||
          prev === "\u2028" ||
          next === "\u2028"
            ? "&#x20;"
            : ch;
        break;
      case "\u00a0":
        piece = "&nbsp;";
        break;
      case "\u2028": {
        const atEdge =
          i === 0 || i === cps.length - 1
            ? i === 0
              ? e.first || e.span
              : e.last || e.span
            : false;
        // `\<newline>` would split a table row, so a cell spells it as a character reference.
        piece = e.table || atEdge || prev === "\u2028" || next === "\u2028" ? "&#x2028;" : "\\\n";
        break;
      }
      case "\u0000":
        piece = "[]{.nul}";
        break;
      case "\u200d": {
        let p = i - 1;
        while (p >= 0 && cps[p] === "️") p--;
        piece = p >= 0 && EMOJI.test(cps[p] as string) && EMOJI.test(next) ? ch : "&#x200D;";
        break;
      }
      default:
        if (isLoneSurrogate(ch)) piece = `[]{.surrogate x=${hex(code)}}`;
        else if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) piece = ref(code);
        else if (code === 0xfffc || isInvisible(ch)) piece = ref(code);
        else piece = ch;
    }
    if (e.force.has(offset) && !piece.startsWith("\\") && piece === ch) piece = `\\${ch}`;
    out += piece;
    offset += ch.length;
  }
  return out;
}

const LS = String.fromCharCode(0x2028);

/** Offsets in a bare run's text to escape because a line would start like block markup. */
function lineStartEscapes(text: string, first: boolean): Set<number> {
  const s = new Set<number>();
  let off = 0;
  text.split(LS).forEach((line, n) => {
    const at = off;
    off += line.length + 1;
    const marker = /^(\d+|[a-z]|[A-Z]|[ivxlcdm]+|[IVXLCDM]+|#|@\w*)([.)])( +|$)/.exec(line);
    if (/^#{1,6}(\s|$)/.test(line)) s.add(at);
    else if (/^>/.test(line)) s.add(at);
    else if (/^[+-](\s|$)/.test(line) || /^--/.test(line) || /^\+[-=+]/.test(line)) s.add(at);
    else if (n > 0 && /^=+$/.test(line)) s.add(at);
    else if (/^\|/.test(line)) s.add(at);
    else if (/^:(\s|$|::)/.test(line)) s.add(at);
    else if (/^~(\s|~|$)/.test(line)) s.add(at);
    else if (first && n === 0 && /^%/.test(line)) s.add(at);
    else if (/^[Tt]able:/.test(line)) s.add(at + 5);
    else if (/^\[[^\]]+\]:/.test(line)) s.add(at);
    else if (marker) {
      const sp = (marker[3] ?? "").length;
      const cap = marker[2] === "." && /^[A-Z]$/.test(marker[1] ?? "");
      if (!cap || sp >= 2) s.add(at + (marker[1] ?? "").length);
    } else if (/^\((\d+|[a-z]|[A-Z]|[ivxlcdm]+|[IVXLCDM]+|@\w*)\)( +|$)/.test(line)) s.add(at);
  });
  return s;
}

function writeInline(
  runsIn: Run[],
  c: Ctx,
  env: {
    table: boolean;
    start?: "line" | "first" | "none";
    heading?: boolean;
    /** The text that follows is the start of a span, link or picture. */
    nextBracket?: boolean;
    /** Copied text stands right before the first run or right after the last one, so neither is at an edge. */
    joinedLeft?: boolean;
    joinedRight?: boolean;
  },
): string {
  const runs = mergeRuns(runsIn);
  const text = runs.map((r) => r.text).join("");
  const counts = {
    dollar: [...text].filter((x) => x === "$").length,
    caret: [...text].filter((x) => x === "^").length,
    tilde: [...text].filter((x) => x === "~").length,
  };
  // classify
  const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
  const forms: Form[] = runs.map((r) => {
    if (r.picture !== undefined || r.newPicture !== undefined) return "picture";
    if (r.link) return "link";
    if (
      r.objData?.startsWith("\u0004") &&
      !r.objData.includes(String.fromCharCode(0)) &&
      !loneSurrogate.test(r.objData)
    )
      return "link";
    return "bare";
  });
  const linkOuts = runs.map((r, i) => (forms[i] === "link" ? writeLink(r, c) : undefined));
  for (const lo of linkOuts) if (lo) counts.dollar += [...lo.dest].filter((x) => x === "$").length;
  const starOk = (r: Run, i: number): boolean => {
    if (
      forms[i] !== "bare" ||
      r.objData !== undefined ||
      r.ws !== c.implicit ||
      r.dir ||
      r.extraAttrs ||
      !r.props
    )
      return false;
    const ks = Object.keys(r.props);
    if (
      ks.length === 0 ||
      !ks.every((k) => (k === "bold" || k === "italic") && r.props?.[k] === "on")
    )
      return false;
    const cps = codePoints(r.text);
    if (!isLetterOrDigit(cps[0]) || !isLetterOrDigit(cps.at(-1))) return false;
    const nextText = runs[i + 1]?.text ?? "";
    if (isMark(codePoints(nextText)[0])) return false;
    return true;
  };
  const eligible = runs.map(starOk);
  const touching = eligible.some((e, i) => e && eligible[i + 1]);
  runs.forEach((r, i) => {
    if (forms[i] !== "bare") return;
    if (eligible[i] && !touching) forms[i] = "star";
    else if (r.props || r.ws !== c.implicit || r.dir || r.extraAttrs || r.objData !== undefined)
      forms[i] = "span";
  });

  let out = "";
  runs.forEach((r, i) => {
    const form = forms[i] as Form;
    const first = i === 0;
    const last = i === runs.length - 1;
    const nextForm = forms[i + 1];
    const nextBracket = last
      ? env.nextBracket === true
      : nextForm === "span" || nextForm === "link" || nextForm === "picture";
    const force =
      first && form === "bare" && env.start !== "none"
        ? lineStartEscapes(r.text, env.start === "first")
        : new Set<number>();
    if (env.heading && last && form === "bare") {
      const tail = /\s(#+)$/.exec(r.text);
      if (tail) force.add(r.text.length - (tail[1] ?? "").length);
      const grp = /\{[^{}]*\}$/.exec(r.text);
      if (grp) force.add(r.text.length - grp[0].length);
    }
    const esc = (span: boolean, text = r.text) =>
      escapeText(text, {
        span,
        first: first && env.joinedLeft !== true,
        last: last && env.joinedRight !== true,
        nextBracket,
        force,
        table: env.table,
        counts,
      });
    const attrs: Attrs = { classes: new Set(), props: { ...(r.props ?? {}) } };
    const style = attrs.props.s133;
    delete attrs.props.s133;
    if (r.objData !== undefined && forms[i] !== "link") {
      attrs.props.s6 = r.objData;
    }
    markLanguage(r.ws, c, attrs, r.via);
    if (r.dir) attrs.dir = r.dir;
    if (r.extraAttrs) attrs.extra = r.extraAttrs;
    switch (form) {
      case "star": {
        const t = esc(false);
        const b = r.props?.bold === "on";
        const it = r.props?.italic === "on";
        out += b && it ? `***${t}***` : b ? `**${t}**` : `*${t}*`;
        return;
      }
      case "bare":
        out += esc(false);
        return;
      case "picture": {
        if (r.newPicture && r.picture === undefined) {
          const cap = esc(true, r.newPicture.caption).replace(/^\[|\]$/g, "");
          delete attrs.props.s6;
          out += `![${cap}](${destination(r.newPicture.file, env.table)})${renderAttrs(attrs, env.table)}`;
          return;
        }
        const obj = r.picture ? findByGuid(c.project, r.picture) : undefined;
        if (obj?.kind === "picture" && obj.file) {
          const cap = esc(true, obj.caption ?? "").replace(/^\[|\]$/g, "");
          out += `![${cap}](${destination(obj.file, env.table)})${renderAttrs({ classes: new Set(), guid: r.picture, props: {} })}`;
        } else {
          const a: Attrs = { classes: new Set(), props: { s6: guidBytes(r.picture ?? "") } };
          out += `[&#xFFFC;]${renderAttrs(a)}`;
        }
        return;
      }
      case "span": {
        if (style !== undefined) attrs.customStyle = style;
        out += `[${esc(true)}]${renderAttrs(attrs, env.table)}`;
        return;
      }
      case "link": {
        const lk = linkOuts[i] as LinkOut;
        for (const k of lk.classes) attrs.classes.add(k);
        if (style === undefined) attrs.classes.add("nostyle");
        else if (style !== "Hyperlink") attrs.customStyle = style;
        Object.assign(attrs, lk.attrs);
        delete attrs.props.s6;
        out += `[${esc(true)}](${destination(lk.dest, env.table)})${renderAttrs(attrs, env.table)}`;
        return;
      }
      default:
        out += esc(false);
    }
  });
  return out;
}

function emptyMarker(typingWs: string | undefined, c: Ctx, via?: "v" | "a"): string {
  const a: Attrs = { classes: new Set(["empty"]), props: {} };
  markLanguage(typingWs ?? "", c, a, via);
  return `[]${renderAttrs(a)}`;
}

type ItemEnv = {
  start?: "line" | "first" | "none";
  heading?: boolean;
  kind?: PatchKind;
  /** The text is a table cell: a pipe is escaped. */
  table?: boolean;
};

function itemText(it: Item, c: Ctx, env: ItemEnv = {}): string {
  if (it.runs.length === 0) return emptyMarker(it.typingWs, c, it.typingVia);
  const patched = c.patch && env.kind ? patchItem(it.runs, c, env) : undefined;
  if (patched !== undefined) return patched;
  const { kind: _kind, ...rest } = env;
  return writeInline(it.runs, c, { table: false, ...rest });
}

// ---- edited blocks keep the runs nobody touched (#325) ----

type PatchKind = "paragraph" | "heading" | "quote" | "list" | "div" | "example";

/** One item of a block as the reader built it, with the source of each of its runs. */
interface Cand {
  kind: PatchKind;
  /** The language of unmarked text where the item stood. */
  implicit: string;
  runs: Run[];
  src: ItemSource;
  used: boolean;
}

interface PatchSource {
  text: string;
  cands: Cand[];
}

const sameStrings = (a: string[] | undefined, b: string[] | undefined) =>
  (a ?? []).join("\u0000") === (b ?? []).join("\u0000");

/** Two runs say the same thing: every field the model has, not the object. */
function sameRun(a: Run, b: Run): boolean {
  return (
    a.text === b.text &&
    a.ws === b.ws &&
    a.via === b.via &&
    a.dir === b.dir &&
    a.picture === b.picture &&
    JSON.stringify(a.newPicture ?? null) === JSON.stringify(b.newPicture ?? null) &&
    a.objData === b.objData &&
    sameStrings(a.extraAttrs, b.extraAttrs) &&
    sameProps(a.props, b.props) &&
    JSON.stringify(a.link ?? null) === JSON.stringify(b.link ?? null)
  );
}

/** Runs that came from one top-level construct, with that construct's source range. */
interface Unit {
  from: number;
  to: number;
  start: number;
  end: number;
}

function unitsOf(extents: [number, number][]): Unit[] | undefined {
  const units: Unit[] = [];
  for (let i = 0; i < extents.length; i++) {
    const [s, e] = extents[i] as [number, number];
    const u = units.at(-1);
    if (u && s < u.start) return undefined;
    if (u && s < u.end) {
      u.to = i + 1;
      u.end = Math.max(u.end, e);
    } else units.push({ from: i, to: i + 1, start: s, end: e });
  }
  return units;
}

/** How many leading units, and the runs in them, the new runs still have as they were. */
function samePrefix(units: Unit[], orig: Run[], runs: Run[]): { units: number; runs: number } {
  let n = 0;
  let j = 0;
  for (const u of units) {
    const len = u.to - u.from;
    if (j + len > runs.length) break;
    let same = true;
    for (let k = 0; k < len; k++)
      if (!sameRun(orig[u.from + k] as Run, runs[j + k] as Run)) same = false;
    if (!same) break;
    n++;
    j += len;
  }
  return { units: n, runs: j };
}

function sameSuffix(
  units: Unit[],
  orig: Run[],
  runs: Run[],
  skipUnits: number,
  skipRuns: number,
): { units: number; runs: number } {
  let n = 0;
  let j = runs.length;
  for (let i = units.length - 1; i >= skipUnits; i--) {
    const u = units[i] as Unit;
    const len = u.to - u.from;
    if (j - len < skipRuns) break;
    let same = true;
    for (let k = 0; k < len; k++)
      if (!sameRun(orig[u.from + k] as Run, runs[j - len + k] as Run)) same = false;
    if (!same) break;
    n++;
    j -= len;
  }
  return { units: n, runs: runs.length - j };
}

interface Fit {
  cand: Cand;
  units: Unit[];
  pre: { units: number; runs: number };
  suf: { units: number; runs: number };
}

function fitOf(cand: Cand, runs: Run[]): Fit | undefined {
  const units = unitsOf(cand.src.extents);
  if (!units || cand.src.extents.length !== cand.runs.length) return undefined;
  const pre = samePrefix(units, cand.runs, runs);
  const suf = sameSuffix(units, cand.runs, runs, pre.units, pre.runs);
  return { cand, units, pre, suf };
}

const NO_NEWLINE: PatchKind[] = ["list", "quote"];

/**
 * An item of an edited block, written from what the reader saw: the units before and after the changed runs are copied
 * from the source, and only the changed runs are written from the model. Undefined when nothing of the item is left to
 * copy, or when copying would put markup next to markup the reader would read differently.
 */
function patchItem(runs: Run[], c: Ctx, env: ItemEnv): string | undefined {
  const patch = c.patch as PatchSource;
  let best: Fit | undefined;
  let bestScore = 0;
  for (const cand of patch.cands) {
    if (cand.used || cand.kind !== env.kind || cand.implicit !== c.implicit) continue;
    const fit = fitOf(cand, runs);
    if (!fit) continue;
    const score = fit.pre.runs + fit.suf.runs;
    if (score > bestScore) {
      best = fit;
      bestScore = score;
    }
  }
  if (!best) return undefined;
  return patchRuns(best, runs, c, env, patch.text, false);
}

/**
 * The inline text of one item with its changed runs written from the model and the rest copied from `text`. `framed`
 * says the copied text is spliced into its own block, so a newline in it keeps the source's own line prefix.
 */
function patchRuns(
  best: Fit,
  runs: Run[],
  c: Ctx,
  env: ItemEnv,
  text: string,
  framed: boolean,
): string | undefined {
  const { cand, units, pre, suf } = best;
  // The old units from `pre.units` up to the suffix are replaced; markup that made no run before or after them stays.
  const changedEnd = units.length - suf.units;
  const from =
    pre.units < changedEnd
      ? (units[pre.units] as Unit).start
      : pre.units > 0
        ? (units[pre.units - 1] as Unit).end
        : cand.src.start;
  const to = pre.units < changedEnd ? (units[changedEnd - 1] as Unit).end : from;
  const head = text.slice(cand.src.start, from);
  const tail = text.slice(to, cand.src.end);
  const mid = runs.slice(pre.runs, runs.length - suf.runs);
  const whole = pre.runs === runs.length && pre.units === units.length;
  if (!framed && NO_NEWLINE.includes(cand.kind) && /\n/.test(head + tail)) return undefined;
  if (whole) {
    cand.used = true;
    return text.slice(cand.src.start, cand.src.end);
  }
  const middle =
    mid.length === 0
      ? ""
      : writeInline(mid, c, {
          table: env.table === true,
          start: pre.runs > 0 ? "none" : env.start,
          nextBracket: tail.startsWith("["),
          joinedLeft: head !== "",
          joinedRight: tail !== "",
          ...(env.heading && suf.runs === 0 ? { heading: true } : {}),
        });
  const space = /\s/;
  if (
    middle !== "" &&
    ((space.test(head.at(-1) ?? "") && space.test(middle[0] ?? "")) ||
      (space.test(middle.at(-1) ?? "") && space.test(tail[0] ?? "")))
  )
    return undefined;
  if (framed && NO_NEWLINE.includes(cand.kind) && middle.includes("\n")) return undefined;
  // Markup that touches markup the reader would read together: `]` then `(`, `[` or `{`; `)` or `}` then `{`.
  const risky = (before: string, after: string) =>
    (before === "]" && "([{".includes(after)) ||
    ((before === ")" || before === "}") && after === "{");
  if (head !== "" && middle + tail !== "" && risky(head.at(-1) ?? "", (middle + tail)[0] ?? ""))
    return undefined;
  if (tail !== "" && middle !== "" && risky(middle.at(-1) ?? "", tail[0] ?? "")) return undefined;
  // A copied delimiter whose flanking depends on its neighbour (`_it_` is not emphasis inside a word) next to new text.
  const flanking = "_~^";
  const word = /[\p{L}\p{N}]/u;
  if (head !== "" && flanking.includes(head.at(-1) ?? "") && word.test((middle + tail)[0] ?? ""))
    return undefined;
  if (tail !== "" && flanking.includes(tail[0] ?? "") && word.test((head + middle).at(-1) ?? ""))
    return undefined;
  cand.used = true;
  return head + middle + tail;
}

function cellText(cell: Cell, c: Ctx): string {
  return writeInline(cell, c, { table: true, start: "line" });
}

/**
 * The edit of one table cell (#419): the changed runs written over their own extent in the cell, so the cell's other
 * runs, its padding, the other cells and the rows stay as written. A cell whose runs cannot be spliced is written whole
 * between its pipes (` text `), still only that cell. A wider cell leaves its column ragged, which is valid.
 */
function patchCell(
  was: Run[],
  now: Run[],
  src: ItemSource,
  c: Ctx,
  text: string,
): { start: number; end: number; text: string } | undefined {
  if (!src.cell) return undefined;
  const whole = { start: src.cell[0], end: src.cell[1], text: ` ${cellText(now, c)} ` };
  if (was.length === 0 || now.length === 0 || src.extents.length !== was.length) return whole;
  const fit = fitOf({ kind: "paragraph", implicit: c.implicit, runs: was, src, used: false }, now);
  if (!fit) return whole;
  const spliced = patchRuns(
    fit,
    now,
    c,
    { kind: "paragraph", start: "line", table: true },
    text,
    true,
  );
  // A copied or written `\` before the next pipe would escape it.
  // A blank at either end of the cell (a neighbour's space left there by the edit) would be trimmed by the reader.
  if (spliced === undefined || /^\s|\s$/.test(spliced)) return whole;
  if (spliced.endsWith("\\") && text[src.end] === "|") return whole;
  return { start: src.start, end: src.end, text: spliced };
}

// ---- blocks ----

interface WriteState {
  first: boolean;
}

function writeGloss(b: GlossBlock): string {
  const fence = b.lines.some((l) => l.text.includes("```")) ? "````" : "```";
  const open = glossOpen(b.id).replace("```", fence);
  return [open, ...b.lines.map(writeTierLine), fence].join("\n");
}

function writeBlock(b: Block, c: Ctx, st: WriteState): string {
  const start = st.first ? "first" : "line";
  st.first = false;
  switch (b.kind) {
    case "paragraph":
      return itemText(b, c, { start, kind: "paragraph" });
    case "heading":
      return `${"#".repeat(b.level)} ${itemText(b, c, { start: "none", heading: true, kind: "heading" })}`;
    case "quote":
      return `> ${itemText(b, c, { start: "line", kind: "quote" }).split("\n").join("\n> ")}`;
    case "list":
      return b.items
        .map((it, i) => {
          const marker = b.ordered ? `${i + 1}.` : "-";
          const pad = " ".repeat(marker.length + 1);
          const body = [
            itemText(it, c, { start: "line", kind: "list" }),
            ...(it.glosses ?? []).map(writeGloss),
          ];
          const lines = body.join("\n\n").split("\n");
          return `${marker} ${lines.map((l, k) => (k > 0 && l !== "" ? pad + l : l)).join("\n")}`;
        })
        .join(b.items.some((it) => it.glosses !== undefined) ? "\n\n" : "\n");
    case "div": {
      // Unmarked text inside a language div is in the div's language (FWMD R-L1-1).
      const inner: Ctx = { ...c, implicit: b.lang ?? c.implicit };
      const head = divAttrs(b, c);
      // A blank line before and after every `:::` of a language div (FWMD R-L0-2, the portable subset).
      const gap = b.lang !== undefined || b.dir !== undefined || b.extraAttrs ? "\n" : "";
      return `::: ${head}\n${gap}${b.paragraphs.map((p) => itemText(p, inner, { start: "line", kind: "div" })).join("\n\n")}\n${gap}:::`;
    }
    case "table": {
      const row = (cells: Cell[]) => `| ${cells.map((x) => cellText(x, c)).join(" | ")} |`;
      const lines = [row(b.header), `|${b.header.map(() => "---").join("|")}|`, ...b.rows.map(row)];
      return lines.join("\n");
    }
    case "gloss":
      return writeGloss(b);
    case "example": {
      const kids = b.children.map((k) =>
        k.kind === "gloss" ? writeGloss(k) : itemText(k, c, { start: "line", kind: "example" }),
      );
      return `::: {.example${b.id ? ` #${b.id}` : ""}}\n\n${kids.join("\n\n")}${kids.length > 0 ? "\n\n" : ""}:::`;
    }
    case "fence":
      return writeFence(b);
  }
}

/** Blocks the paragraph round trip would flatten: Guide extensions and divs that carry a language or unknown attributes. */
const isGuide = (b: Block) =>
  b.kind === "gloss" ||
  (b.kind === "list" && b.items.some((it) => it.glosses !== undefined)) ||
  b.kind === "example" ||
  b.kind === "fence" ||
  (b.kind === "div" && (b.lang !== undefined || b.dir !== undefined || b.extraAttrs !== undefined));

/** Regroups the standard blocks through FieldWorks paragraphs, so the fallbacks (a div for a row that cannot be a row) are the writer's. */
function normalize(blocks: Block[], analysis: string, styles: StyleNames): Block[] {
  const out: Block[] = [];
  let seg: Block[] = [];
  const flush = () => {
    if (seg.length > 0)
      out.push(...fromParagraphs(toParagraphs(seg, analysis, styles), analysis, styles));
    seg = [];
  };
  for (const b of blocks) {
    if (isGuide(b)) {
      flush();
      out.push(b);
    } else seg.push(b);
  }
  flush();
  return out;
}

// ---- front matter ----

function usedWritingSystems(blocks: Block[]): string[] {
  const seen: string[] = [];
  const add = (r: Run[] | undefined, typing?: string) => {
    for (const x of r ?? []) if (x.ws !== "" && !seen.includes(x.ws)) seen.push(x.ws);
    if (typing && !seen.includes(typing)) seen.push(typing);
  };
  const addGloss = (g: GlossBlock) => {
    for (const l of g.lines) if (l.tag && !seen.includes(l.tag)) seen.push(l.tag);
  };
  for (const b of blocks) {
    switch (b.kind) {
      case "paragraph":
      case "heading":
      case "quote":
        add(b.runs, b.runs.length === 0 ? b.typingWs : undefined);
        break;
      case "list":
        for (const it of b.items) {
          add(it.runs, it.runs.length === 0 ? it.typingWs : undefined);
          for (const g of it.glosses ?? []) addGloss(g);
        }
        break;
      case "div":
        if (b.lang && !seen.includes(b.lang)) seen.push(b.lang);
        for (const p of b.paragraphs) add(p.runs, p.runs.length === 0 ? p.typingWs : undefined);
        break;
      case "table":
        for (const cell of [...b.header, ...b.rows.flat()]) add(cell);
        break;
      case "gloss":
        addGloss(b);
        break;
      case "example":
        for (const k of b.children) {
          if (k.kind === "gloss") addGloss(k);
          else add(k.runs, k.runs.length === 0 ? k.typingWs : undefined);
        }
        break;
      default:
        break;
    }
  }
  return seen;
}

const q = (s: string) => `"${s.replace(/[\\"]/g, "\\$&")}"`;

function frontMatterText(c: Ctx, blocks: Block[], fm: FrontMatter | null): string {
  const lines = ["---", `fwmd: ${fm?.fwmd ?? 1}`];
  if (c.vernacular) lines.push(`vernacular: ${q(c.vernacular)}`);
  if (c.analysis) lines.push(`analysis: ${q(c.analysis)}`);
  if (fm?.writingSystems !== undefined) {
    // Tags are written as the file spelled them; an entry matches its tag case-insensitively.
    const tags: string[] = Object.keys(fm?.writingSystems ?? {});
    for (const t of [c.vernacular, c.analysis, ...usedWritingSystems(blocks)])
      if (t && !tags.some((x) => x.toLowerCase() === t.toLowerCase())) tags.push(t);
    lines.push("writing-systems:");
    for (const tag of tags) {
      const ws = findWritingSystem(fm?.writingSystems, tag) ?? {};
      lines.push(`  ${isBare(tag) ? tag : q(tag)}:`);
      if (ws.name !== undefined) lines.push(`    name: ${q(ws.name)}`);
      if (ws.font !== undefined) lines.push(`    font: ${q(ws.font)}`);
      if (ws.keyboard !== undefined) lines.push(`    keyboard: ${q(ws.keyboard)}`);
      if (ws.direction !== undefined) lines.push(`    direction: ${ws.direction}`);
    }
  }
  lines.push(...(fm?.extra ?? []), "---");
  return lines.join("\n");
}

// ---- entry points ----

/**
 * Writes a document: what the reader saw and nobody edited comes back as it was; the rest is written canonically.
 *
 * An edited block (#325) is written as its own source with only the changed runs written over: each run records the
 * source extent of the top-level construct it came from, the runs an edit left alone (nested spans, adjacent spans,
 * attributes, links) and the block's frame (markers, fences, attributes, the gaps between blocks) are copied byte for
 * byte, and the construct of a changed run is written again from the model.
 *
 * An edited pipe-table cell (#419) is written the same way: only its changed runs, or at worst only that cell between
 * its pipes; the other cells, the pipes, the padding and the delimiter row stay as written, so a cell that grows leaves
 * its column ragged (valid commonmark_x). Grid tables are not read, so they have no counterpart; the table has no
 * attribute line. A change of shape (a cell, row or column added or removed) writes the table whole.
 *
 * What stays a limit, each in its own place: a block whose frame the edit changed (a heading's level,
 * a list's items, a div's language) or whose runs have no recorded source, is written whole from the model, so its
 * markup is canonical. The `project`, `vernacular`, `analysis` and `tableStyles` options apply to what is written from
 * the model; a block or run copied from the source stays as the author wrote it, whatever the options say. The writer
 * also leaves a run whole when copying would put markup next to markup the reader would read together (`]` then `(`).
 * `lossless.test.ts` pins both sides.
 */
export function serialize(doc: FwmdDocument, options: WriteOptions = {}): string {
  if (doc.source && options.canonical !== true && options.mode !== "inline") {
    return serializeLossless(doc, doc.source, options);
  }
  return serializeCanonical(doc, options);
}

function context(doc: FwmdDocument, options: WriteOptions): Ctx {
  const project = options.project;
  return {
    analysis: options.analysis ?? (project ? projectTag(project, project.analysis) : doc.analysis),
    vernacular:
      options.vernacular ?? (project ? projectTag(project, project.vernacular) : doc.vernacular),
    implicit: "",
    project,
    opts: options,
  };
}

function bodyText(blocks: Block[], c: Ctx, options: WriteOptions): string {
  const tableStyles = options.tableStyles ?? c.project?.tableStyles;
  const normalized = normalize(blocks, "", styleNames(tableStyles));
  const st: WriteState = { first: true };
  return normalized.map((b) => writeBlock(b, c, st)).join("\n\n");
}

const withoutRuns = (b: Block): string =>
  JSON.stringify(b, (k, v) => (k === "runs" || k === "range" ? undefined : v));

/**
 * An edited block written as its own source with the runs that changed written over their extents: the block's frame
 * (markers, fences, attributes, the line ends and spaces between its lines) stays as the author wrote it. Undefined
 * when anything but runs changed (a heading's level, a list's items, a div's language) or a run's source is unknown.
 */
function spliceBlock(
  blocks: Block[],
  sg: SourceMap["segments"][number],
  text: string,
  c: Ctx,
  start: "first" | "line",
): string | undefined {
  if (blocks.length !== sg.blocks.length) return undefined;
  const edits: { start: number; end: number; text: string }[] = [];
  let at = 0;
  for (let k = 0; k < blocks.length; k++) {
    const neu = blocks[k] as Block;
    const orig = JSON.parse(sg.blocks[k] as string) as Block;
    if (orig.kind === "table" && neu.kind === "table") {
      const shape = (t: typeof orig) =>
        JSON.stringify([t.header.length, t.rows.map((r) => r.length)]);
      if (shape(orig) !== shape(neu)) return undefined;
      const was = [...orig.header, ...orig.rows.flat()];
      const now = [...neu.header, ...neu.rows.flat()];
      for (let n = 0; n < was.length; n++) {
        const a = was[n] as Cell;
        const b = now[n] as Cell;
        if (JSON.stringify(a) === JSON.stringify(b)) continue;
        const source = sg.items[at + n];
        if (!source) return undefined;
        const edit = patchCell(a, b, source, c, text);
        if (!edit) return undefined;
        edits.push(edit);
      }
      at += was.length;
      continue;
    }
    if (orig.kind !== neu.kind || withoutRuns(orig) !== withoutRuns(neu)) return undefined;
    const was = itemsOf(orig);
    const now = itemsOf(neu);
    if (was.length !== now.length) return undefined;
    const implicit = orig.kind === "div" ? (orig.lang ?? "") : c.implicit;
    const ctx: Ctx = { ...c, implicit };
    for (let n = 0; n < was.length; n++, at++) {
      const a = (was[n] as Item).runs;
      const b = (now[n] as Item).runs;
      if (JSON.stringify(a) === JSON.stringify(b)) continue;
      const source = sg.items[at];
      if (!source || b.length === 0 || !isPatchKind(orig.kind)) return undefined;
      const env: ItemEnv = {
        kind: orig.kind,
        start:
          orig.kind === "heading"
            ? "none"
            : start === "first" && k === 0 && n === 0
              ? "first"
              : "line",
        ...(orig.kind === "heading" ? { heading: true } : {}),
      };
      const cand: Cand = { kind: orig.kind, implicit, runs: a, src: source, used: false };
      const fit = fitOf(cand, b);
      if (!fit) return undefined;
      const inline = patchRuns(fit, b, ctx, env, text, true);
      if (inline === undefined) return undefined;
      edits.push({ start: source.start, end: source.end, text: inline });
    }
  }
  if (edits.length === 0) return undefined;
  edits.sort((x, y) => x.start - y.start);
  let out = "";
  let pos = sg.start;
  for (const e of edits) {
    if (e.start < pos || e.end > sg.end) return undefined;
    out += text.slice(pos, e.start) + e.text;
    pos = e.end;
  }
  return out + text.slice(pos, sg.end);
}

/** The items of the stretches an edited block may come from, with the source of their runs. */
function patchSource(src: SourceMap, segs: Set<number>): PatchSource {
  const cands: Cand[] = [];
  for (const k of [...segs].sort((a, b) => a - b)) {
    const sg = src.segments[k];
    if (!sg) continue;
    let at = 0;
    for (const json of sg.blocks) {
      const block = JSON.parse(json) as Block;
      const implicit = block.kind === "div" ? (block.lang ?? "") : "";
      // A table's cells took their places in `items` too; none is an item an edited block can copy from.
      if (block.kind === "table") at += block.header.length + block.rows.flat().length;
      for (const it of itemsOf(block)) {
        const source = sg.items[at++];
        if (source && it.runs.length > 0 && isPatchKind(block.kind))
          cands.push({ kind: block.kind, implicit, runs: it.runs, src: source, used: false });
      }
    }
  }
  return { text: src.text, cands };
}

const isPatchKind = (k: string): k is PatchKind =>
  k === "paragraph" ||
  k === "heading" ||
  k === "quote" ||
  k === "list" ||
  k === "div" ||
  k === "example";

/** The whole document in canonical form: every block is written from the model. */
export function serializeCanonical(doc: FwmdDocument, options: WriteOptions = {}): string {
  const c = context(doc, options);
  const tableStyles = options.tableStyles ?? c.project?.tableStyles;
  const blocks = normalize(doc.blocks, "", styleNames(tableStyles));
  const st: WriteState = { first: true };
  const body = blocks.map((b) => writeBlock(b, c, st)).join("\n\n");
  if (options.mode === "inline") return body;
  const parts: string[] = [];
  if (options.writeFrontMatter !== false) parts.push(frontMatterText(c, blocks, doc.frontMatter));
  if (body !== "") parts.push(body);
  return `${parts.join("\n\n")}\n`;
}

/**
 * Lossless by construction: the front matter and every top-level construct the model still holds exactly as the reader
 * built it are copied from the source, with the text between them; only edited, added or removed blocks are written
 * from the model. `serialize(parse(x))` is `x` (line ends and byte order mark included).
 */
function serializeLossless(doc: FwmdDocument, src: SourceMap, options: WriteOptions): string {
  const c = context(doc, options);
  const text = src.text;
  const json = doc.blocks.map((b) => JSON.stringify(b));
  type Item =
    | { kind: "kept"; seg: number; text?: string }
    | { kind: "new"; blocks: Block[]; segs: Set<number> };
  const items: Item[] = [];
  let seg = 0;
  let i = 0;
  const LOOKAHEAD = 8;
  const keepSilent = () => {
    // A construct that made no block (a comment, a rule, a note) is not the model's: it stays where it was.
    while (seg < src.segments.length && (src.segments[seg]?.blocks.length ?? 1) === 0) {
      items.push({ kind: "kept", seg });
      seg++;
    }
  };
  while (i < doc.blocks.length) {
    keepSilent();
    let found = -1;
    for (let k = seg; k < Math.min(src.segments.length, seg + LOOKAHEAD); k++) {
      const s = src.segments[k] as SourceMap["segments"][number];
      if (s.blocks.length > 0 && s.blocks.every((j, o) => json[i + o] === j)) {
        found = k;
        break;
      }
    }
    if (found >= 0) {
      const s = src.segments[found] as SourceMap["segments"][number];
      items.push({ kind: "kept", seg: found });
      i += s.blocks.length;
      seg = found + 1;
    } else {
      const last = items.at(-1);
      const b = doc.blocks[i] as Block;
      // An edit of the block the reader made here: its own source with the changed runs written over.
      const sg = src.segments[seg];
      if (sg && sg.blocks.length > 0) {
        const n = sg.blocks.length;
        const next = json[i + n];
        const spliced = spliceBlock(
          doc.blocks.slice(i, i + n),
          sg,
          text,
          c,
          items.length === 0 ? "first" : "line",
        );
        if (
          spliced !== undefined &&
          !(next !== undefined && sg.blocks.every((j, o) => json[i + 1 + o] === j))
        ) {
          items.push({ kind: "kept", seg, text: spliced });
          seg++;
          i += n;
          continue;
        }
      }
      // The stretches this block may be an edit of: the ones the reader made just ahead, whose runs it may still hold.
      const near = new Set<number>();
      for (let k = seg; k < Math.min(src.segments.length, seg + LOOKAHEAD); k++) near.add(k);
      if (last?.kind === "new") {
        last.blocks.push(b);
        for (const k of near) last.segs.add(k);
      } else items.push({ kind: "new", blocks: [b], segs: near });
      i++;
    }
  }
  if (src.segments.slice(seg).every((t) => t.blocks.length === 0)) keepSilent();
  const fmEdited = JSON.stringify(doc.frontMatter) !== src.frontMatterJson;
  const fmRaw = text.slice(0, src.frontMatterEnd);
  let out = "";
  if (options.writeFrontMatter !== false) {
    if (fmEdited) {
      const blocks = normalize(
        doc.blocks,
        "",
        styleNames(options.tableStyles ?? c.project?.tableStyles),
      );
      out += frontMatterText(c, blocks, doc.frontMatter);
      out += items.length > 0 ? "\n\n" : "\n";
    } else out += fmRaw;
  }
  if (items.length === 0) {
    // No block: nothing was read or everything was removed.
    if (!fmEdited && src.segments.length === 0) out += text.slice(src.frontMatterEnd);
    else if (fmEdited) out = out.replace(/\n\n$/, "\n");
  }
  let prev: Item | undefined;
  for (const it of items) {
    if (it.kind === "kept") {
      const s = src.segments[it.seg] as SourceMap["segments"][number];
      if (!prev) {
        if (fmEdited) out += "";
        else if (it.seg === 0) out += text.slice(src.frontMatterEnd, s.start);
        else if (src.frontMatterEnd > 0) out += "\n";
      } else if (prev.kind === "kept" && prev.seg === it.seg - 1) {
        out += text.slice((src.segments[prev.seg] as SourceMap["segments"][number]).end, s.start);
      } else out += "\n\n";
      out += it.text ?? text.slice(s.start, s.end);
    } else {
      if (prev) out += "\n\n";
      else if (!fmEdited && src.frontMatterEnd > 0) out += "\n";
      out += bodyText(it.blocks, { ...c, patch: patchSource(src, it.segs) }, options);
    }
    prev = it;
  }
  if (prev) {
    if (prev.kind === "kept" && prev.seg === src.segments.length - 1) {
      out += text.slice((src.segments[prev.seg] as SourceMap["segments"][number]).end);
    } else out += "\n";
  }
  return (src.bom ? "\uFEFF" : "") + (src.eol === "\r\n" ? out.replace(/\n/g, "\r\n") : out);
}
