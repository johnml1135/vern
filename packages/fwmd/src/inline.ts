// mdast phrasing content -> flat runs with the writing system resolved per run.
import type { Nodes, PhrasingContent } from "mdast";
import { type AttrBlock, type AttrItem, CLASSES, checkPair, PARAGRAPH_KEYS } from "./attributes.ts";
import { nearest } from "./chars.ts";
import { classifyDestination, findByGuid, findByPath, isGuid } from "./links.ts";
import type { LinkData, ParseOptions, Project, Props, Run } from "./model.ts";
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
  analysis: string;
  vernacular: string;
  options: ParseOptions;
  project?: Project;
  report: FindingSink;
  normalize: boolean;
}

interface Piece {
  text: string;
  ws?: string;
  wsLevel: number;
  props: Props;
  levels: Record<string, number>;
  link?: LinkData;
  objData?: string;
  picture?: string;
}

interface Frame {
  start: number;
  depth: number;
  attrs?: Interpreted;
  fixed?: Props;
}

export interface Interpreted {
  ws?: string;
  vernacular: boolean;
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
  } = {},
): Interpreted {
  const out: Interpreted = { vernacular: false, props: {}, classes: new Set(), paragraph: {} };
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
  let wsItem: AttrItem | undefined;
  for (const it of block.items) {
    if (it.kind === "hash") {
      report(
        "fwmd.syntax.malformed-attribute",
        block.start,
        block.start + 2,
        "An identifier is not part of the notation.",
      );
      continue;
    }
    if (it.kind === "bare") {
      report(
        "fwmd.syntax.unknown-attribute",
        it.start,
        it.end,
        `\`${it.name}\` is not an attribute; a class starts with a dot.`,
      );
      continue;
    }
    if (it.kind === "class") {
      if (!(CLASSES as readonly string[]).includes(it.name) && !opts.allow?.includes(it.name)) {
        report("fwmd.syntax.unknown-attribute", it.start, it.end, `Unknown class \`.${it.name}\`.`);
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
      continue;
    }
    const raw = fix(it.value) ?? "";
    // p6=150:rel is the relative font size.
    if (it.name === "p6" && /^-?\d+:rel$/.test(raw)) {
      out.props.fontsize = raw.split(":")[0] ?? "";
      out.props.fontsizeUnit = "rel";
      continue;
    }
    const chk = checkPair(it.name, raw);
    if (!chk.ok) {
      report(
        chk.reason === "unknown"
          ? "fwmd.syntax.unknown-attribute"
          : "fwmd.syntax.malformed-attribute",
        it.start,
        it.end,
        chk.reason === "unknown"
          ? `Unknown attribute \`${it.name}\`.`
          : `\`${raw}\` is not a value of \`${it.name}\`.`,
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
      case "ws": {
        out.ws = chk.value;
        wsItem = it;
        const known = opts.project ? Object.keys(opts.project.writingSystems) : null;
        if (known && !known.includes(chk.value)) {
          report(
            "fwmd.ws.unknown",
            it.start,
            it.end,
            `The project has no writing system \`${chk.value}\`.`,
            {
              choices: known,
              nearest: nearest(chk.value, known),
            },
          );
        }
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
  if (vItem && wsItem) {
    report(
      "fwmd.syntax.duplicate-attribute",
      vItem.start,
      vItem.end,
      "`.v` and `ws=` name two writing systems.",
    );
  }
  void src;
  return out;
}

export class InlineConverter {
  private pieces: Piece[] = [];
  private frames: Frame[] = [];
  private emph: { bold?: boolean; italic?: boolean; depth: number }[] = [];
  private linkCtx: { link?: LinkData; objData?: string; picture?: string }[] = [];

  private readonly ctx: InlineContext;
  constructor(ctx: InlineContext) {
    this.ctx = ctx;
  }

  /** Converts the children of one paragraph (or cell) into runs. */
  convert(children: PhrasingContent[]): Run[] {
    this.pieces = [];
    this.frames = [];
    this.walk(children);
    return this.finish();
  }

  private attrOpts(inTable: boolean): { inTable: boolean; project?: Project } {
    return { inTable, ...(this.ctx.project ? { project: this.ctx.project } : {}) };
  }

  private walk(nodes: Nodes[]): void {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] as Nodes;
      switch (node.type) {
        case "text":
          this.text(node.value);
          break;
        case "strong":
          this.emph.push({ bold: true, depth: this.frames.length });
          this.walk(node.children);
          this.emph.pop();
          break;
        case "emphasis":
          this.emph.push({ italic: true, depth: this.frames.length });
          this.walk(node.children);
          this.emph.pop();
          break;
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
          this.link(node, attrTok);
          break;
        }
        case "inlineCode":
          this.ctx.report(
            "fwmd.syntax.unsupported-markup",
            node.position?.start.offset ?? 0,
            node.position?.end.offset ?? 0,
            "A code span has no counterpart.",
          );
          this.add(node.value);
          break;
        case "html":
          this.ctx.report(
            "fwmd.syntax.unsupported-markup",
            node.position?.start.offset ?? 0,
            node.position?.end.offset ?? 0,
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
        this.frames.push({ start: this.pieces.length, depth: this.frames.length + 1 });
        break;
      case "sup-open":
        this.frames.push({
          start: this.pieces.length,
          depth: this.frames.length + 1,
          fixed: { superscript: "super" },
        });
        break;
      case "sub-open":
        this.frames.push({
          start: this.pieces.length,
          depth: this.frames.length + 1,
          fixed: { superscript: "sub" },
        });
        break;
      case "close": {
        const f = this.frames.pop();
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
    const ws = at.vernacular ? this.ctx.vernacular : at.ws;
    if (ws !== undefined && piece.wsLevel < depth) {
      piece.ws = ws;
      piece.wsLevel = depth;
    }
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
    const piece: Piece = { text, wsLevel: 0, props: {}, levels: {} };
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
    this.pieces.push(piece);
  }

  private link(node: Nodes & { type: "link" | "image" }, tok: Token | undefined): void {
    const ctx = this.ctx;
    const at = tok?.attrs
      ? interpretAttributes(tok.attrs, ctx.pre.work, ctx.report, this.attrOpts(tok.inTable))
      : null;
    const start = node.position?.start.offset ?? 0;
    const end = tok?.attrs?.end ?? node.position?.end.offset ?? 0;
    const res = resolveLink(node.url, at, ctx, start, end, node.type === "image");
    const depth = this.frames.length + 1;
    const frame: Frame = { start: this.pieces.length, depth };
    this.frames.push(frame);
    this.linkCtx.push({
      ...(res.link ? { link: res.link } : {}),
      ...(res.objData !== undefined ? { objData: res.objData } : {}),
      ...(res.picture !== undefined ? { picture: res.picture } : {}),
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
    const synthetic: Interpreted = at ?? {
      vernacular: false,
      props: {},
      classes: new Set(),
      paragraph: {},
    };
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

  private finish(): Run[] {
    const runs: Run[] = [];
    for (const p of this.pieces) {
      const text = this.ctx.normalize ? p.text.normalize("NFD") : p.text;
      const run: Run = { text, ws: p.ws ?? this.ctx.analysis };
      if (Object.keys(p.props).length > 0) run.props = { ...p.props };
      if (p.link) run.link = p.link;
      if (p.objData !== undefined) run.objData = p.objData;
      if (p.picture !== undefined) run.picture = p.picture;
      const last = runs.at(-1);
      if (last && sameKind(last, run)) last.text += run.text;
      else runs.push(run);
    }
    return runs;
  }
}

function sameKind(a: Run, b: Run): boolean {
  if (a.ws !== b.ws) return false;
  if (a.link || b.link || a.picture || b.picture) return false;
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
