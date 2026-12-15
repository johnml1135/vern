// mdast phrasing content -> flat runs with the writing system resolved per run.
import type { Nodes, PhrasingContent } from "mdast";
import { type AttrBlock, type AttrItem, CLASSES, checkPair, PARAGRAPH_KEYS } from "./attributes.ts";
import { nearest } from "./chars.ts";
import { classifyDestination, findByGuid, findByPath, isGuid } from "./links.ts";
import {
  findWritingSystem,
  type ItemSource,
  isLangTag,
  type LinkData,
  type ParseOptions,
  type Project,
  type Props,
  type Range0,
  type Run,
  type WritingSystem,
} from "./model.ts";
import type { Prepass, Token } from "./prepass.ts";

export type FindingSink = (
  id: string,
  start: number,
  end: number,
  message: string,
  extra?: { fix?: string; choices?: string[]; nearest?: string[] },
) => void;

export interface InlineContext {
  pre: Prepass;
  /** The tag `.a` stands for ("" when the file declares none). */
  analysis: string;
  /** The tag `.v` stands for ("" when the file declares none). */
  vernacular: string;
  /** What `interpretAttributes` needs to check a tag against the front matter. */
  tags: { vernacular: string; analysis: string; writingSystems?: Record<string, WritingSystem> };
  options: ParseOptions;
  project?: Project;
  report: FindingSink;
  normalize: boolean;
  /** Told of each link to a `#id` whose text reads like an example number, `(2)` or `(2b)` (FWMD R-L2-8). */
  exampleRef?: (id: string, start: number, end: number, link: Range0) => void;
}

interface Piece {
  text: string;
  ws?: string;
  wsLevel: number;
  via?: "v" | "a";
  dir?: "ltr" | "rtl";
  dirLevel: number;
  extra: string[];
  props: Props;
  levels: Record<string, number>;
  link?: LinkData;
  objData?: string;
  picture?: string;
  newPicture?: { file: string; caption: string };
  /** The top-level construct the piece came from (an index into the converter's list), or -1 for a bare stretch. */
  construct: number;
  /** For a bare stretch: how many constructs were complete before it. */
  gap: number;
}

interface Frame {
  start: number;
  depth: number;
  attrs?: Interpreted;
  fixed?: Props;
}

export interface Interpreted {
  /** `lang=` as the author wrote it. */
  lang?: string;
  dir?: "ltr" | "rtl";
  vernacular: boolean;
  /** `.a` (FWMD R-L1-3). */
  analysisClass: boolean;
  /** Attributes nobody here defines, verbatim; they are kept, never reported. */
  extra: string[];
  props: Props;
  classes: Set<string>;
  guid?: string;
  tool?: string;
  url?: string;
  surrogate?: string;
  objData?: string;
  customStyle?: string;
  /** Paragraph-level properties found in the block (for divs and empty markers). */
  paragraph: Props;
}

const hexDecode = (hex: string): string => {
  let s = "";
  for (let i = 0; i + 4 <= hex.length; i += 4)
    s += String.fromCharCode(Number.parseInt(hex.slice(i, i + 4), 16));
  return s;
};

/** Reads an attribute block into what it says, reporting syntax findings. */
export function interpretAttributes(
  block: AttrBlock,
  src: string,
  report: FindingSink,
  opts: {
    inTable?: boolean;
    allow?: readonly string[];
    division?: boolean;
    project?: Project;
    /** The tags the file declares, so `.v` / `.a` without one is reported (FWMD R-L1-4). */
    tags?: {
      vernacular: string;
      analysis: string;
      /** The front matter's `writing-systems`, when it has one (FWMD R-L1-6). */
      writingSystems?: Record<string, WritingSystem>;
    };
  } = {},
): Interpreted {
  const out: Interpreted = emptyInterpreted();
  const seen = new Map<string, AttrItem>();
  const fix = (v: string | undefined) => (opts.inTable && v ? v.replace(/\\\|/g, "|") : v);
  if (block.closed && block.items.length === 0) {
    report(
      "fwmd.syntax.malformed-attribute",
      block.start,
      block.start + 2,
      "An empty attribute block.",
    );
    return out;
  }
  let vItem: AttrItem | undefined;
  let aItem: AttrItem | undefined;
  let langItem: AttrItem | undefined;
  for (const it of block.items) {
    // FWMD defines `lang`, `dir`, `.v`, `.a`; what it does not define is kept verbatim and never reported
    // under `fwmd.*` (owner ruling 2026-12-14).
    if (it.kind === "hash" || it.kind === "bare") {
      out.extra.push(src.slice(it.start, it.end));
      continue;
    }
    if (it.kind === "class") {
      if (!(CLASSES as readonly string[]).includes(it.name) && !opts.allow?.includes(it.name)) {
        out.extra.push(src.slice(it.start, it.end));
        continue;
      }
      if (seen.has(`.${it.name}`)) {
        report(
          "fwmd.syntax.duplicate-attribute",
          it.start,
          it.end,
          `Class \`.${it.name}\` is repeated.`,
        );
        continue;
      }
      seen.set(`.${it.name}`, it);
      out.classes.add(it.name);
      if (it.name === "v") {
        out.vernacular = true;
        vItem = it;
      }
      if (it.name === "a") {
        out.analysisClass = true;
        aItem = it;
      }
      continue;
    }
    const raw = fix(it.value) ?? "";
    // p6=150:rel is the relative font size.
    if (it.name === "p6" && /^-?\d+:rel$/.test(raw)) {
      out.props.fontsize = raw.split(":")[0] ?? "";
      out.props.fontsizeUnit = "rel";
      continue;
    }
    if (it.name === "ws") {
      // `ws=` of earlier Motif drafts: not accepted, no alias (FWMD L1). The text stays in no language.
      out.extra.push(src.slice(it.start, it.end));
      report(
        "vern.lang.ws-removed",
        it.start,
        it.end,
        "`ws=` is not accepted any more; write `lang=` with a BCP 47 tag.",
      );
      continue;
    }
    const chk = checkPair(it.name, raw);
    if (!chk.ok && chk.reason === "unknown") {
      out.extra.push(src.slice(it.start, it.end));
      continue;
    }
    if (!chk.ok) {
      // A Motif extension with a value Motif does not read: kept as written, reported by Motif's layer (not `fwmd.*`).
      out.extra.push(src.slice(it.start, it.end));
      report(
        "vern.attribute.malformed",
        it.start,
        it.end,
        `\`${raw}\` is not a value of \`${it.name}\`.`,
      );
      continue;
    }
    if (seen.has(chk.key)) {
      report("fwmd.syntax.duplicate-attribute", it.start, it.end, `\`${it.name}\` is repeated.`);
      continue;
    }
    seen.set(chk.key, it);
    if (chk.unknownNumber) {
      report(
        "fwmd.prop.unknown-number",
        it.start,
        it.end,
        `Property number ${it.name} is not one FieldWorks defines.`,
      );
    }
    switch (chk.key) {
      case "lang": {
        langItem = it;
        if (isLangTag(chk.value)) {
          out.lang = chk.value;
          const t = opts.tags;
          const same = (x: string) => x.toLowerCase() === chk.value.toLowerCase();
          if (
            t?.writingSystems &&
            !findWritingSystem(t.writingSystems, chk.value) &&
            !same(t.vernacular) &&
            !same(t.analysis)
          ) {
            report(
              "fwmd.ws.undeclared",
              it.start,
              it.end,
              `\`${chk.value}\` is not listed under \`writing-systems\`.`,
            );
          }
        } else {
          // FWMD R-L1-2: the element is left as it is.
          report(
            "fwmd.lang.invalid-tag",
            it.start,
            it.end,
            `\`${chk.value}\` is not a BCP 47 language tag.`,
          );
        }
        break;
      }
      case "dir": {
        if (chk.value === "ltr" || chk.value === "rtl") out.dir = chk.value;
        else
          report("vern.lang.bad-dir", it.start, it.end, `\`dir=${chk.value}\` must be ltr or rtl.`);
        break;
      }
      case "custom-style": {
        out.customStyle = chk.value;
        const list = opts.division
          ? opts.project?.styles?.paragraph
          : opts.project?.styles?.character;
        if (list && !list.includes(chk.value)) {
          report(
            "fwmd.style.unknown",
            it.start,
            it.end,
            `The project has no style \`${chk.value}\`.`,
            {
              nearest: nearest(chk.value, list),
            },
          );
        }
        break;
      }
      case "guid":
        out.guid = chk.value;
        break;
      case "tool":
        out.tool = chk.value;
        break;
      case "url":
        out.url = chk.value;
        break;
      case "x":
        out.surrogate = chk.value;
        break;
      default: {
        const sx = /^s(\d+)x$/.exec(chk.key);
        const target = PARAGRAPH_KEYS.has(chk.key) && opts.division ? out.paragraph : out.props;
        if (sx) {
          if (sx[1] === "6") out.objData = hexDecode(chk.value);
          else out.props[`s${sx[1]}`] = hexDecode(chk.value);
        } else if (chk.key === "s6") out.objData = chk.value;
        else target[chk.key] = chk.value;
      }
    }
  }
  // FWMD R-L1-4: the element is left unchanged when the front matter declares no such tag.
  if (opts.tags && vItem && out.vernacular && !opts.tags.vernacular) {
    report(
      "fwmd.lang.no-vernacular",
      vItem.start,
      vItem.end,
      "The front matter has no `vernacular:`.",
    );
    out.vernacular = false;
  }
  if (opts.tags && aItem && out.analysisClass && !opts.tags.analysis) {
    report("fwmd.lang.no-analysis", aItem.start, aItem.end, "The front matter has no `analysis:`.");
    out.analysisClass = false;
  }
  // FWMD R-L1-5: `.v` or `.a` with `lang=`, or `.v` with `.a`, names the language twice.
  const named = [vItem, aItem, langItem].filter((x): x is AttrItem => x !== undefined);
  if (named.length > 1) {
    const second = named[1] as AttrItem;
    report(
      "fwmd.lang.duplicate",
      second.start,
      second.end,
      "This element names its language twice.",
    );
    out.vernacular = false;
    out.analysisClass = false;
    delete out.lang;
  }
  return out;
}

export const emptyInterpreted = (): Interpreted => ({
  vernacular: false,
  analysisClass: false,
  extra: [],
  props: {},
  classes: new Set(),
  paragraph: {},
});

export class InlineConverter {
  private pieces: Piece[] = [];
  private frames: Frame[] = [];
  private emph: { bold?: boolean; italic?: boolean; depth: number }[] = [];
  private linkCtx: {
    link?: LinkData;
    objData?: string;
    picture?: string;
    newPicture?: { file: string; caption: string };
  }[] = [];
  /** Top-level constructs of the item being read, in source order (#325). */
  private constructs: { start: number; end: number }[] = [];
  /** The top-level construct being read: a node (emphasis, link) or a span's frames. */
  private top: { start: number; kind: "node" | "frame" } | undefined;
  private sourceOk = true;
  /** Where each converted item's runs came from, keyed by the runs array the reader returned. */
  readonly sources = new Map<Run[], ItemSource>();
  /** Where the text being converted starts in the document: a table cell is parsed on its own, so its offsets need it. */
  base = 0;

  private readonly ctx: InlineContext;
  /** The language of unmarked text: "" (none), or the `lang` of the div being read. */
  implicit = "";
  constructor(ctx: InlineContext) {
    this.ctx = ctx;
  }

  /** Converts the children of one paragraph (or cell) into runs. */
  convert(children: PhrasingContent[], record = false): Run[] {
    this.pieces = [];
    this.frames = [];
    this.constructs = [];
    this.top = undefined;
    this.sourceOk = true;
    this.walk(children);
    const runs = this.finish(record ? children : undefined);
    return runs;
  }

  private pos(offset: number | undefined): number {
    return (offset ?? 0) + this.base;
  }

  private beginNode(start: number): boolean {
    if (this.top) return false;
    this.top = { start, kind: "node" };
    return true;
  }

  private endNode(end: number): void {
    if (this.top?.kind === "node") this.constructs.push({ start: this.top.start, end });
    this.top = undefined;
  }

  /** A span's closing token ends the top-level construct when the frames are all closed. */
  private endFrames(tok: Token): void {
    if (this.top?.kind !== "frame" || this.frames.length > 0) return;
    this.constructs.push({ start: this.top.start, end: Math.max(tok.end, tok.attrs?.end ?? 0) });
    this.top = undefined;
  }

  private attrOpts(inTable: boolean) {
    return {
      inTable,
      tags: this.ctx.tags,
      ...(this.ctx.project ? { project: this.ctx.project } : {}),
    };
  }

  private walk(nodes: Nodes[]): void {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] as Nodes;
      switch (node.type) {
        case "text":
          this.text(node.value);
          break;
        case "strong":
        case "emphasis": {
          const top = this.beginNode(this.pos(node.position?.start.offset));
          this.emph.push(
            node.type === "strong"
              ? { bold: true, depth: this.frames.length }
              : { italic: true, depth: this.frames.length },
          );
          this.walk(node.children);
          this.emph.pop();
          if (top) this.endNode(this.pos(node.position?.end.offset));
          break;
        }
        case "break":
          this.add(" ");
          break;
        case "link":
        case "image": {
          const next = nodes[i + 1];
          let attrTok: Token | undefined;
          if (next?.type === "text" && next.value.length > 0) {
            const first = next.value[0] as string;
            const list = this.ctx.pre.tokens.get(first);
            if (list?.[0]?.kind === "link") {
              attrTok = list.shift();
              // Drop the token and its filler from the following text.
              let k = 1;
              while (next.value[k] === this.ctx.pre.filler) k++;
              next.value = next.value.slice(k);
            }
          }
          const top = this.beginNode(this.pos(node.position?.start.offset));
          this.link(node, attrTok);
          if (top) this.endNode(attrTok?.attrs?.end ?? this.pos(node.position?.end.offset));
          break;
        }
        case "inlineCode":
          this.ctx.report(
            "fwmd.syntax.unsupported-markup",
            this.pos(node.position?.start.offset),
            this.pos(node.position?.end.offset),
            "A code span has no counterpart.",
          );
          this.add(node.value);
          break;
        case "html":
          this.ctx.report(
            "fwmd.syntax.unsupported-markup",
            this.pos(node.position?.start.offset),
            this.pos(node.position?.end.offset),
            "Raw HTML has no counterpart.",
          );
          this.add(node.value);
          break;
        default:
          if ("children" in node) this.walk(node.children as Nodes[]);
          else if ("value" in node) this.add(String((node as { value: string }).value));
      }
    }
  }

  private text(value: string): void {
    const pre = this.ctx.pre;
    let buf = "";
    const flush = () => {
      if (buf) this.add(buf.replace(/\n/g, " "));
      buf = "";
    };
    for (let k = 0; k < value.length; k++) {
      const ch = value[k] as string;
      if (ch === pre.filler) continue;
      const lit = pre.literals.get(ch);
      if (lit !== undefined) {
        buf += lit;
        continue;
      }
      const list = pre.tokens.get(ch);
      const tok = list?.[0];
      if (!tok) {
        buf += ch;
        continue;
      }
      flush();
      list?.shift();
      this.token(tok);
    }
    flush();
  }

  private token(tok: Token): void {
    switch (tok.kind) {
      case "open":
        if (!this.top) this.top = { start: tok.start, kind: "frame" };
        this.frames.push({ start: this.pieces.length, depth: this.frames.length + 1 });
        break;
      case "sup-open":
        if (!this.top) this.top = { start: tok.start, kind: "frame" };
        this.frames.push({
          start: this.pieces.length,
          depth: this.frames.length + 1,
          fixed: { superscript: "super" },
        });
        break;
      case "sub-open":
        if (!this.top) this.top = { start: tok.start, kind: "frame" };
        this.frames.push({
          start: this.pieces.length,
          depth: this.frames.length + 1,
          fixed: { superscript: "sub" },
        });
        break;
      case "close": {
        const f = this.frames.pop();
        this.endFrames(tok);
        if (!f || !tok.attrs) break;
        const at = interpretAttributes(
          tok.attrs,
          this.ctx.pre.work,
          this.ctx.report,
          this.attrOpts(tok.inTable),
        );
        if (at.classes.has("nul")) this.add("\u0000");
        if (at.classes.has("surrogate")) {
          const code = Number.parseInt(at.surrogate ?? "FFFD", 16);
          this.add(String.fromCharCode(Number.isNaN(code) ? 0xfffd : code));
        }
        this.apply(f, at);
        break;
      }
      case "sup-close":
      case "sub-close": {
        const f = this.frames.pop();
        this.endFrames(tok);
        if (f) this.apply(f, null);
        break;
      }
      default:
        break;
    }
  }

  /** Applies a span's attributes to the pieces inside it, unless an inner mark already set them. */
  private apply(f: Frame, at: Interpreted | null): void {
    const depth = f.depth;
    for (let p = f.start; p < this.pieces.length; p++) {
      const piece = this.pieces[p] as Piece;
      if (at) this.applyTo(piece, at, depth);
      if (f.fixed) this.setProps(piece, f.fixed, depth);
    }
  }

  private applyTo(piece: Piece, at: Interpreted, depth: number): void {
    const ws = at.vernacular ? this.ctx.vernacular : at.analysisClass ? this.ctx.analysis : at.lang;
    if (ws !== undefined && piece.wsLevel < depth) {
      piece.ws = ws;
      piece.wsLevel = depth;
      if (at.vernacular) piece.via = "v";
      else if (at.analysisClass) piece.via = "a";
      else delete piece.via;
    }
    if (at.dir !== undefined && piece.dirLevel < depth) {
      piece.dir = at.dir;
      piece.dirLevel = depth;
    }
    // An outer span's own attributes come before those of an inner one already applied.
    piece.extra.unshift(...at.extra.filter((x) => !piece.extra.includes(x)));
    const props: Props = { ...at.props };
    if (at.customStyle !== undefined) props.s133 = at.customStyle;
    this.setProps(piece, props, depth);
    if (at.objData !== undefined && piece.objData === undefined) piece.objData = at.objData;
  }

  private setProps(piece: Piece, props: Props, depth: number): void {
    for (const [k, v] of Object.entries(props)) {
      if ((piece.levels[k] ?? 0) < depth) {
        piece.props[k] = v;
        piece.levels[k] = depth;
      }
    }
  }

  private add(text: string): void {
    if (text === "") return;
    const piece: Piece = {
      text,
      wsLevel: 0,
      dirLevel: 0,
      extra: [],
      props: {},
      levels: {},
      construct: this.top ? this.constructs.length : -1,
      gap: this.constructs.length,
    };
    for (const e of this.emph) {
      if (e.bold) {
        piece.props.bold = "on";
        piece.levels.bold = e.depth;
      }
      if (e.italic) {
        piece.props.italic = "on";
        piece.levels.italic = e.depth;
      }
    }
    const lc = this.linkCtx.at(-1);
    if (lc?.link) piece.link = lc.link;
    if (lc?.objData !== undefined) piece.objData = lc.objData;
    if (lc?.picture !== undefined) piece.picture = lc.picture;
    if (lc?.newPicture !== undefined) piece.newPicture = lc.newPicture;
    this.pieces.push(piece);
  }

  private link(node: Nodes & { type: "link" | "image" }, tok: Token | undefined): void {
    const ctx = this.ctx;
    const at = tok?.attrs
      ? interpretAttributes(tok.attrs, ctx.pre.work, ctx.report, this.attrOpts(tok.inTable))
      : null;
    const start = this.pos(node.position?.start.offset);
    const end = tok?.attrs?.end ?? this.pos(node.position?.end.offset);
    const res = resolveLink(node.url, at, ctx, start, end, node.type === "image");
    // A picture with no guid is a new picture (FWMD owner ruling 2026-12-15): its file and caption are kept.
    if (node.type === "image" && res.picture === undefined)
      res.newPicture = { file: node.url, caption: node.alt ?? "" };
    if (node.type === "link" && ctx.exampleRef && node.url.length > 1 && node.url.startsWith("#")) {
      const label = textOf(node);
      if (/^\(\d+[a-z]*\)$/.test(label)) {
        const at0 = ctx.pre.work.slice(start, end).lastIndexOf(node.url);
        const from = at0 >= 0 ? start + at0 : start;
        ctx.exampleRef(node.url.slice(1), from, from + node.url.length, { start, end });
      }
    }
    const depth = this.frames.length + 1;
    const frame: Frame = { start: this.pieces.length, depth };
    this.frames.push(frame);
    this.linkCtx.push({
      ...(res.link ? { link: res.link } : {}),
      ...(res.objData !== undefined ? { objData: res.objData } : {}),
      ...(res.picture !== undefined ? { picture: res.picture } : {}),
      ...(res.newPicture !== undefined ? { newPicture: res.newPicture } : {}),
    });
    if (node.type === "image") {
      this.add("￼");
    } else {
      const before = this.pieces.length;
      this.walk(node.children);
      void before;
    }
    this.linkCtx.pop();
    this.frames.pop();
    // The link's own attributes act like a span around its text.
    const synthetic: Interpreted = at ?? emptyInterpreted();
    const styled: Props = {};
    if (
      node.type === "link" &&
      !synthetic.classes.has("nostyle") &&
      synthetic.customStyle === undefined
    ) {
      styled.s133 = "Hyperlink";
    }
    for (let p = frame.start; p < this.pieces.length; p++) {
      const piece = this.pieces[p] as Piece;
      this.setProps(piece, styled, depth);
      this.applyTo(piece, synthetic, depth);
    }
  }

  private finish(record?: PhrasingContent[]): Run[] {
    const runs: Run[] = [];
    const extents: [number, number][] = [];
    const rel = (o: number | undefined) => (o === undefined ? undefined : o + this.base);
    const first = rel(record?.[0]?.position?.start.offset);
    const lastEnd = rel(record?.at(-1)?.position?.end.offset);
    const known = first !== undefined && lastEnd !== undefined;
    const done = this.constructs;
    // The constructs must follow one another; if they do not (a span that crosses an emphasis), keep no source.
    const ordered = done.every(
      (c, i) => c.start <= c.end && (i === 0 || (done[i - 1] as { end: number }).end <= c.start),
    );
    const ok = known && this.sourceOk && this.top === undefined && ordered;
    const extentOf = (p: Piece): [number, number] | undefined => {
      if (!ok) return undefined;
      if (p.construct >= 0) {
        const c = done[p.construct];
        return c ? [c.start, c.end] : undefined;
      }
      const a = p.gap === 0 ? (first as number) : (done[p.gap - 1] as { end: number }).end;
      const b =
        p.gap < done.length ? (done[p.gap] as { start: number }).start : (lastEnd as number);
      return [a, Math.max(a, b)];
    };
    for (const p of this.pieces) {
      const text = this.ctx.normalize ? p.text.normalize("NFD") : p.text;
      const run: Run = { text, ws: p.ws ?? this.implicit };
      if (p.via && p.ws) run.via = p.via;
      if (p.dir) run.dir = p.dir;
      if (p.extra.length > 0) run.extraAttrs = [...p.extra];
      if (Object.keys(p.props).length > 0) run.props = { ...p.props };
      if (p.link) run.link = p.link;
      if (p.objData !== undefined) run.objData = p.objData;
      if (p.picture !== undefined) run.picture = p.picture;
      if (p.newPicture !== undefined) run.newPicture = p.newPicture;
      const ext = extentOf(p);
      const last = runs.at(-1);
      if (last && sameKind(last, run)) {
        last.text += run.text;
        const e = extents.at(-1);
        if (e && ext) {
          e[0] = Math.min(e[0], ext[0]);
          e[1] = Math.max(e[1], ext[1]);
        }
      } else {
        runs.push(run);
        if (ext) extents.push([ext[0], ext[1]]);
      }
    }
    if (record && ok && runs.length > 0 && extents.length === runs.length)
      this.sources.set(runs, { start: first as number, end: lastEnd as number, extents });
    return runs;
  }
}

function textOf(n: Nodes): string {
  if ("value" in n && typeof n.value === "string") return n.value;
  return "children" in n ? (n.children as Nodes[]).map(textOf).join("") : "";
}

function sameKind(a: Run, b: Run): boolean {
  if (a.ws !== b.ws || a.dir !== b.dir || a.via !== b.via) return false;
  if ((a.extraAttrs ?? []).join("\u0000") !== (b.extraAttrs ?? []).join("\u0000")) return false;
  if (a.link || b.link || a.picture || b.picture || a.newPicture || b.newPicture) return false;
  if (a.objData !== b.objData) return false;
  const pa = a.props ?? {};
  const pb = b.props ?? {};
  const ka = Object.keys(pa);
  if (ka.length !== Object.keys(pb).length) return false;
  return ka.every((k) => pa[k] === pb[k]);
}

interface Resolved {
  link?: LinkData;
  objData?: string;
  picture?: string;
  newPicture?: { file: string; caption: string };
}

/** Resolves a destination and its attributes into link data; project-aware findings are added here. */
function resolveLink(
  url: string,
  at: Interpreted | null,
  ctx: InlineContext,
  start: number,
  end: number,
  image: boolean,
): Resolved {
  const report = ctx.report;
  const project = ctx.project;
  if (image) {
    const guid = at?.guid;
    if (guid && project?.objects) {
      const o = findByGuid(project, guid);
      if (o?.kind !== "picture")
        report("fwmd.picture.unknown", start, end, "The project has no such picture.");
    }
    const res: Resolved = {};
    if (guid) res.picture = guid;
    return res;
  }
  const dest = classifyDestination(url, ctx.options.projectName);
  const guidAttr = at?.guid;
  if (dest.form === "external") {
    if (guidAttr) {
      report("fwmd.link.guid-mismatch", start, end, "An external address cannot carry guid=.");
      return { objData: `\u0004${url}` };
    }
    return { objData: `\u0004${at?.url ?? url}` };
  }
  const named = [guidAttr, dest.guid, dest.aliasGuid].filter((g): g is string => g !== undefined);
  if (named.some((g) => g.toLowerCase() !== (named[0] ?? "").toLowerCase())) {
    report("fwmd.link.guid-mismatch", start, end, "The address and guid= name two objects.");
    return {};
  }
  // A link into another project is never resolved against this one.
  const stored = at?.url && /^silfw:\/\//i.test(at.url) ? classifyDestination(at.url) : undefined;
  const otherDb =
    dest.form === "D" && dest.project !== undefined && dest.project !== ctx.options.projectName
      ? dest.project
      : (dest.database ?? stored?.database);
  let guid = named[0];
  if (otherDb !== undefined) {
    guid = guid ?? stored?.guid;
    if (!guid) {
      report("fwmd.link.not-found", start, end, "A link into another project needs a guid.");
      return {};
    }
    const link: LinkData = { guid };
    const tool = dest.tool ?? stored?.tool;
    if (tool) link.tool = tool;
    link.database = otherDb;
    return { link };
  }
  let obj = guid ? findByGuid(project, guid) : undefined;
  const byPath = dest.path && dest.form !== "B" ? findByPath(project, dest.path) : [];
  if (dest.form === "B" && !ctx.options.linkBase) {
    report(
      "fwmd.link.relative-without-base",
      start,
      end,
      "A relative link needs the path of the file it is in.",
    );
    return {};
  }
  if (!guid) {
    if (dest.path && project?.objects) {
      if (byPath.length === 1) {
        obj = byPath[0];
        guid = obj?.guid;
      } else if (byPath.length > 1) {
        report("fwmd.link.ambiguous", start, end, "The path names several objects.", {
          choices: byPath.map((o) => `${o.path ?? ""} (${o.guid})`),
        });
        return {};
      } else {
        report("fwmd.link.not-found", start, end, "No object at this path.");
        return {};
      }
    } else if (!dest.path) {
      report("fwmd.link.not-found", start, end, "The link names no object.");
      return {};
    }
  } else if (!obj && project?.objects) {
    if (ctx.options.unknownGuids === "rebind" && byPath.length === 1) {
      obj = byPath[0];
      guid = obj?.guid;
      report("fwmd.link.rebound", start, end, "Bound to the object at this path.");
    } else {
      report("fwmd.link.broken", start, end, "The project has no object with this guid.");
    }
  }
  if (obj && guidAttr && obj.path && dest.path && dest.form === "A") {
    const same = dest.path.normalize("NFC") === obj.path.normalize("NFC");
    if (!same)
      report(
        "fwmd.link.stale-path",
        start,
        end,
        "The path is out of date; the guid is the identity.",
      );
  }
  if (at?.classes.has("broken") || obj?.deleted) {
    report("fwmd.link.broken", start, end, "The target was deleted.");
  }
  if (!guid || !isGuid(guid)) return {};
  const link: LinkData = { guid };
  const tool =
    at?.tool ?? obj?.tool ?? dest.tool ?? (byPath.length === 1 ? byPath[0]?.tool : undefined);
  if (tool) link.tool = tool;
  if (dest.tag) link.tag = dest.tag;
  if (at?.url) {
    if (!/^silfw:\/\//i.test(at.url) && obj) {
      report(
        "fwmd.syntax.malformed-attribute",
        start,
        end,
        "url= on a link to a project object must be a silfw URL.",
      );
    } else if (stored?.guid && stored.guid.toLowerCase() !== guid.toLowerCase()) {
      report(
        "fwmd.link.url-rebuilt",
        start,
        end,
        "The stored URL named another object; it is rebuilt.",
      );
    } else {
      return { link: { url: at.url } };
    }
  }
  return { link };
}
