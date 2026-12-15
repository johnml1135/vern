// fwmd text -> typed document model. micromark/mdast parses CommonMark; the pre-pass masks what it lacks.
import type {
  Heading,
  List,
  Paragraph as MdParagraph,
  Nodes,
  PhrasingContent,
  Root,
  RootContent,
} from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { type AttrBlock, scanAttributes } from "./attributes.ts";
import { LineIndex } from "./chars.ts";
import { isFenceKind, parseFenceBody } from "./fences.ts";
import { type FrontMatterResult, parseFrontMatter } from "./frontmatter.ts";
import { analyseGloss, numberExamples, parseTierLine } from "./gloss.ts";
import {
  emptyInterpreted,
  InlineConverter,
  type Interpreted,
  interpretAttributes,
} from "./inline.ts";
import { itemsOf } from "./items.ts";
import type {
  Block,
  Cell,
  DivBlock,
  DivParagraph,
  ExampleBlock,
  Finding,
  FwmdDocument,
  GlossBlock,
  Item,
  ItemSource,
  ListBlock,
  ListItem,
  ParseOptions,
  Range0,
  Run,
  Severity,
  SourceMap,
} from "./model.ts";
import { findWritingSystem, isLangTag, projectTag } from "./model.ts";
import { type Prepass, prepass } from "./prepass.ts";

const SEVERITY: Record<string, Severity> = {
  "fwmd.prop.unknown-number": "warning",
  "fwmd.ws.undeclared": "warning",
  "vern.lang.ws-removed": "warning",
  "vern.interlinear.removed": "warning",
  "fwmd.link.broken": "warning",
  "fwmd.text.unnormalizable": "warning",
  "fwmd.link.stale-path": "suggestion",
  "fwmd.link.rebound": "suggestion",
  "fwmd.link.url-rebuilt": "suggestion",
};

export const severityOf = (id: string): Severity => SEVERITY[id] ?? "error";

interface Mutable {
  findings: Finding[];
  index: LineIndex;
}

function makeFinding(
  m: Mutable,
  id: string,
  start: number,
  end: number,
  message: string,
  extra: { fix?: string; choices?: string[]; nearest?: string[] } = {},
): void {
  const a = m.index.position(start);
  const b = m.index.position(Math.max(start, end));
  const f: Finding = {
    id,
    severity: severityOf(id),
    message,
    range: {
      start: { line: a.line - 1, character: a.column - 1 },
      end: { line: b.line - 1, character: b.column - 1 },
    },
  };
  if (extra.fix !== undefined) f.fix = extra.fix;
  if (extra.choices) f.choices = extra.choices;
  if (extra.nearest) f.nearest = extra.nearest;
  m.findings.push(f);
}

const blankKeep = (s: string) => s.replace(/[^\n]/g, " ");

function escapeFirstLine(line: string): string {
  const m = /^(\s*\d+)([.)])(.*)$/.exec(line);
  if (m) return `${m[1]}\\${m[2]}${m[3]}`;
  return `\\${line}`;
}

export function parse(input: string, options: ParseOptions = {}): FwmdDocument {
  const text = (input.startsWith("﻿") ? input.slice(1) : input).replace(/\r\n?/g, "\n");
  const inline = options.mode === "inline";
  const m: Mutable = { findings: [], index: new LineIndex(text) };
  const report = (
    id: string,
    start: number,
    end: number,
    message: string,
    extra?: { fix?: string; choices?: string[]; nearest?: string[] },
  ) => makeFinding(m, id, start, end, message, extra);

  const fm: FrontMatterResult = inline
    ? { bodyStart: 0, frontMatter: null, problems: [], keyLines: {}, refused: false }
    : parseFrontMatter(text);
  for (const p of fm.problems) report(p.id, p.start, p.end, p.message);
  const analysis =
    fm.frontMatter?.analysis ??
    options.analysis ??
    projectTag(options.project, options.project?.analysis);
  const vernacular =
    fm.frontMatter?.vernacular ??
    options.vernacular ??
    projectTag(options.project, options.project?.vernacular);
  const empty: FwmdDocument = {
    frontMatter: fm.frontMatter,
    analysis,
    vernacular,
    blocks: [],
    findings: m.findings,
  };
  const bom = input.startsWith("\uFEFF");
  const eol: "\n" | "\r\n" = /\r\n/.test(input) ? "\r\n" : "\n";
  if (fm.refused) {
    return {
      ...empty,
      source: {
        text,
        eol,
        bom,
        frontMatterEnd: text.length,
        frontMatterJson: JSON.stringify(fm.frontMatter),
        exampleRefs: [],
        segments: [],
      },
    };
  }

  let body = blankKeep(text.slice(0, fm.bodyStart)) + text.slice(fm.bodyStart);

  // Quotes nested beyond the reader's depth are one finding and stay text.
  const deepLines: [number, number][] = [];
  {
    let off = 0;
    for (const line of body.split("\n")) {
      const q = /^(?:\s*>)+/.exec(line);
      if (q && (q[0].match(/>/g)?.length ?? 0) > 100) deepLines.push([off, off + line.length]);
      off += line.length + 1;
    }
    for (const [a, b] of deepLines) {
      report("fwmd.syntax.too-deep", a, b, "Text nested deeper than the reader allows.");
      body = body.slice(0, a) + blankKeep(body.slice(a, b)) + body.slice(b);
    }
  }

  // FWMD R-L1-2: the tags the front matter declares are tags too.
  for (const key of ["analysis", "vernacular"] as const) {
    const tag = fm.frontMatter?.[key];
    const line = fm.keyLines[key];
    if (tag && line && !isLangTag(tag)) {
      report(
        "fwmd.lang.invalid-tag",
        line.start,
        line.end,
        `\`${tag}\` is not a BCP 47 language tag.`,
      );
    }
  }
  const pre = prepass(body);
  for (const f of pre.findings)
    report(f.id, f.start, f.end, f.message, f.fix !== undefined ? { fix: f.fix } : {});

  const project = options.project;
  const tableStyles = options.tableStyles ?? project?.tableStyles;
  const exampleRefs: { id: string; start: number; end: number; link: Range0 }[] = [];
  const ictx = {
    pre,
    analysis,
    vernacular,
    tags: {
      analysis,
      vernacular,
      ...(fm.frontMatter?.writingSystems ? { writingSystems: fm.frontMatter.writingSystems } : {}),
    },
    options,
    ...(project ? { project } : {}),
    report,
    normalize: options.normalize !== false,
    exampleRef: (id: string, start: number, end: number, link: Range0) =>
      exampleRefs.push({ id, start, end, link }),
  };
  const conv = new InlineConverter(ictx);
  /** The tag an element's `.v`, `.a` or `lang=` names (FWMD R-L1-3), if any. */
  const langOf = (at: Interpreted): string | undefined =>
    at.vernacular ? vernacular : at.analysisClass ? analysis : at.lang;

  // The text micromark parses: tables, interlinear content and deep lines are blanked.
  let micro = pre.masked.replace(/\t/g, " ");
  const blankRange = (a: number, b: number) => {
    micro = micro.slice(0, a) + blankKeep(micro.slice(a, b)) + micro.slice(b);
  };
  for (const t of pre.tables) blankRange(t.start, t.end);
  for (const d of pre.divs) {
    if (isInterlinearHead(d.head)) {
      report(
        "vern.interlinear.removed",
        d.open.start,
        d.open.end,
        "`{.interlinear}` is not read any more; write a gloss fence: ```{.gloss #id} with \\tx-<tag>, \\mb-<tag>, \\ge-<tag> and \\ft-<tag> lines.",
      );
    }
  }

  const tree: Root = fromMarkdown(micro);
  const entries: { start: number; end: number; make: () => Block[] }[] = [];

  const paragraphRuns = (node: MdParagraph | Heading): Run[] =>
    conv.convert(node.children as PhrasingContent[], true);
  const range = (n: Nodes) => ({
    start: n.position?.start.offset ?? 0,
    end: n.position?.end.offset ?? 0,
  });

  const inDiv = (off: number) => pre.divs.find((d) => off >= d.contentStart && off <= d.contentEnd);

  const lineStarts: number[] = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
  const lineText = (n: number): string => {
    const a = lineStarts[n] ?? text.length;
    const b = text.indexOf("\n", a);
    return text.slice(a, b < 0 ? text.length : b);
  };

  /** The `{.gloss #id}` info string of a fenced code node, or null when it is some other fence. */
  const glossInfo = (node: {
    position?: Nodes["position"];
  }): { id?: string; at: number } | null => {
    const n = (node.position?.start.line ?? 1) - 1;
    const open = lineText(n);
    const m = /^[\s>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:`{3,}|~{3,})\s*(\{.*)$/.exec(open);
    if (!m) return null;
    const at = (lineStarts[n] ?? 0) + open.length - (m[1] ?? "").length;
    const attrs = scanAttributes(text, at, (lineStarts[n] ?? 0) + open.length);
    if (!attrs.closed || !attrs.wellFormed) return null;
    if (!attrs.items.some((i) => i.kind === "class" && i.name === "gloss")) return null;
    const hash = attrs.items.find((i) => i.kind === "hash");
    const id = hash ? hash.name.replace(/^#/, "") : undefined;
    return id ? { id, at } : { at };
  };

  const seenIds = new Set<string>();
  /** Registers an `id` (FWMD R-L2-7: unique across glosses and groups); `line` is the 0-based line of its opening. */
  const registerId = (id: string | undefined, line: number): void => {
    if (!id) return;
    const lineStart = lineStarts[line] ?? 0;
    const open = lineText(line);
    const k = open.indexOf(`#${id}`);
    const a = lineStart + (k >= 0 ? k : 0);
    if (seenIds.has(id))
      report("fwmd.gloss.duplicate-id", a, a + id.length + 1, `The id \`${id}\` is used twice.`);
    seenIds.add(id);
  };

  /** Reads a gloss fence into a block and reports what FWMD's checker reports about it. */
  const glossBlock = (
    node: { position?: Nodes["position"]; value: string },
    info: { id?: string },
    keep: boolean,
  ): GlossBlock => {
    const r = range(node as Nodes);
    const openLine = (node.position?.start.line ?? 1) - 1;
    const valueLines = node.value === "" ? [] : node.value.split("\n");
    const lines: GlossBlock["lines"] = [];
    const where: { line: number; prefix: number; raw: string }[] = [];
    valueLines.forEach((v, k) => {
      const n = openLine + 1 + k;
      const src = lineText(n);
      const prefix = Math.max(0, src.length - v.length);
      const raw = src.slice(prefix);
      if (raw.trim() === "") return;
      lines.push(parseTierLine(raw));
      where.push({ line: n, prefix, raw });
    });
    const block: GlossBlock = { kind: "gloss", lines, range: r };
    if (info.id !== undefined) block.id = info.id;
    if (keep) registerId(info.id, openLine);
    const wsMap = fm.frontMatter?.writingSystems;
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    for (const p of analyseGloss(block, { vernacular, analysis }).problems) {
      if (p.id === "fwmd.ws.undeclared") {
        const tag = p.tag ?? "";
        if (!wsMap || findWritingSystem(wsMap, tag) || same(tag, vernacular) || same(tag, analysis))
          continue;
      }
      let a: number;
      let b: number;
      if (p.line < 0) {
        a = lineStarts[openLine] ?? 0;
        b = a + lineText(openLine).length;
      } else {
        const w = where[p.line] as (typeof where)[number];
        const base = (lineStarts[w.line] ?? 0) + w.prefix;
        const l = lines[p.line] as GlossBlock["lines"][number];
        const tok = /\S+/.exec(w.raw);
        const [x, y] =
          p.span === "first"
            ? [tok?.index ?? 0, (tok?.index ?? 0) + (tok?.[0].length ?? 0)]
            : p.span === "mark"
              ? [0, 3]
              : p.span === "tag"
                ? [l.tag === "" ? 3 : 4, Math.max(4 + (l.tag?.length ?? 0), 4)]
                : [0, 3 + (l.tag !== undefined ? 1 + l.tag.length : 0)];
        a = base + x;
        b = base + y;
      }
      report(p.id, a, b, p.message);
    }
    return block;
  };

  const exampleBlock = (d: (typeof pre.divs)[number], attrs: AttrBlock): ExampleBlock => {
    const hash = attrs.items.find((i) => i.kind === "hash");
    const id = hash ? hash.name.replace(/^#/, "") : undefined;
    const openLine = new LineIndex(text).position(d.open.start).line - 1;
    registerId(id, openLine);
    const children: ExampleBlock["children"] = [];
    for (const node of tree.children) {
      const r = range(node);
      if (r.start < d.contentStart || r.start > d.contentEnd) continue;
      if (node.type === "paragraph") {
        const { marker: _mk, ...rest } = makeParagraph(node, false);
        children.push({ kind: "paragraph", ...rest, range: r });
      } else if (node.type === "code" && glossInfo(node)) {
        children.push(glossBlock(node, glossInfo(node) as { id?: string }, true));
      } else {
        report(
          "fwmd.syntax.unsupported-markup",
          r.start,
          Math.min(r.end, text.indexOf("\n", r.start) < 0 ? r.end : text.indexOf("\n", r.start)),
          "An example group holds gloss fences and paragraphs.",
        );
      }
    }
    if (!children.some((c) => c.kind === "gloss"))
      report(
        "fwmd.example.empty",
        d.open.start,
        d.open.end,
        "An example group has no gloss block.",
      );
    const block: ExampleBlock = {
      kind: "example",
      children,
      range: { start: d.open.start, end: d.close?.end ?? d.contentEnd },
    };
    if (id !== undefined) block.id = id;
    return block;
  };

  const makeParagraph = (
    node: MdParagraph,
    divStyled: boolean,
  ): Item & { marker?: Interpreted } => {
    const r = range(node);
    const marker = emptyMarker(pre, r.start, r.end, report);
    if (marker) {
      const at = interpretAttributes(marker.attrs, pre.work, report, {
        division: true,
        tags: ictx.tags,
        ...(project ? { project } : {}),
      });
      const ws = langOf(at) ?? conv.implicit;
      const item: Item & { marker?: Interpreted } = { runs: [], typingWs: ws, marker: at };
      if (ws !== "" && at.vernacular) item.typingVia = "v";
      else if (ws !== "" && at.analysisClass) item.typingVia = "a";
      return item;
    }
    void divStyled;
    return { runs: paragraphRuns(node) };
  };

  const listBlock = (node: List): ListBlock => {
    const items: ListItem[] = [];
    for (const li of node.children) {
      const first = li.children[0];
      const item: ListItem =
        first?.type === "paragraph"
          ? makeParagraph(first, false)
          : { runs: [], typingWs: conv.implicit };
      items.push(item);
      // A fence can be the item's first child (`- ```{.gloss}`): then the item has no text of its own.
      for (const extra of first?.type === "paragraph" ? li.children.slice(1) : li.children) {
        const r = range(extra);
        // An item holds one paragraph and the gloss fences after it.
        const gl = extra.type === "code" ? glossInfo(extra) : null;
        if (extra.type === "code" && gl) {
          item.glosses = [...(item.glosses ?? []), glossBlock(extra, gl, true)];
          continue;
        }
        report(
          "fwmd.syntax.unsupported-markup",
          r.start,
          r.end,
          "A list item is one paragraph and its gloss fences; a nested list has no counterpart.",
        );
      }
    }
    return { kind: "list", ordered: node.ordered === true, items, range: range(node) };
  };

  const headingFinding = (node: Heading) => {
    const r = range(node);
    const line = body.slice(r.start, r.end);
    const mm = /(?<!\\)(\{#[^}]*\})\s*#*\s*$/.exec(line);
    if (mm && /^#{1,6}\s/.test(line)) {
      const at = r.start + mm.index;
      report(
        "fwmd.syntax.unsupported-markup",
        at,
        at + (mm[1] ?? "").length,
        "Heading attributes have no counterpart.",
        {
          fix: `\\${mm[1]}`,
        },
      );
    }
  };

  const convertNode = (node: RootContent, styledDiv: boolean): Block[] => {
    const r = range(node);
    switch (node.type) {
      case "paragraph": {
        const item = makeParagraph(node, styledDiv);
        if (
          item.marker &&
          (item.marker.customStyle !== undefined || Object.keys(item.marker.paragraph).length > 0)
        ) {
          const div: DivBlock = {
            kind: "div",
            style: item.marker.customStyle ?? "Normal",
            props: { ...item.marker.paragraph },
            paragraphs: [{ runs: [], ...(item.typingWs ? { typingWs: item.typingWs } : {}) }],
            range: r,
          };
          return [div];
        }
        const { marker: _marker, ...rest } = item;
        return [{ kind: "paragraph", ...rest, range: r }];
      }
      case "heading": {
        headingFinding(node);
        if (node.depth > 3) {
          report("fwmd.heading.too-deep", r.start, r.end, "Headings go three levels deep.");
          return [{ kind: "paragraph", runs: paragraphRuns(node), range: r }];
        }
        return [
          { kind: "heading", level: node.depth as 1 | 2 | 3, runs: paragraphRuns(node), range: r },
        ];
      }
      case "list":
        return [listBlock(node)];
      case "blockquote": {
        const out: Block[] = [];
        for (const child of node.children) {
          if (child.type === "paragraph")
            out.push({ kind: "quote", runs: paragraphRuns(child), range: range(child) });
          else out.push(...convertNode(child, styledDiv));
        }
        return out;
      }
      case "code": {
        if (isFenceKind(node.lang)) return [{ ...parseFenceBody(node.lang, node.value), range: r }];
        const gl = glossInfo(node);
        if (gl) return [glossBlock(node, gl, true)];
        report("fwmd.syntax.unsupported-markup", r.start, r.end, "Code has no counterpart.");
        return [];
      }
      case "html":
        report("fwmd.syntax.unsupported-markup", r.start, r.end, "Raw HTML has no counterpart.");
        return [];
      case "thematicBreak":
        report(
          "fwmd.syntax.unsupported-markup",
          r.start,
          r.end,
          "A thematic break has no counterpart.",
        );
        return [];
      case "definition":
        return []; // the pre-pass reported it
      default:
        report(
          "fwmd.syntax.unsupported-markup",
          r.start,
          r.end,
          `${node.type} has no counterpart.`,
        );
        return [];
    }
  };

  for (const node of tree.children) {
    const r = range(node);
    const d = inDiv(r.start);
    if (d) continue; // collected with its div below
    entries.push({ start: r.start, end: r.end, make: () => convertNode(node, false) });
  }

  // Divs.
  for (const d of pre.divs) {
    const attrs = d.head.startsWith("{")
      ? scanAttributes(body, body.indexOf("{", d.headStart), d.open.end)
      : null;
    const endOff = d.close?.end ?? d.contentEnd;
    entries.push({
      start: d.open.start,
      end: endOff,
      make: () => {
        if (attrs?.items.some((i) => i.kind === "class" && i.name === "example"))
          return [exampleBlock(d, attrs)];
        const at: Interpreted = attrs
          ? interpretAttributes(attrs, body, report, {
              division: true,
              tags: ictx.tags,
              ...(project ? { project } : {}),
            })
          : emptyInterpreted();
        const divLang = langOf(at);
        const outerImplicit = conv.implicit;
        conv.implicit = divLang ?? outerImplicit;
        const style = at.customStyle ?? (attrs ? "Normal" : d.head || "Normal");
        const props: Record<string, string> = { ...at.paragraph, ...at.props };
        const paragraphs: DivParagraph[] = [];
        for (const node of tree.children) {
          const r = range(node);
          if (r.start < d.contentStart || r.start > d.contentEnd) continue;
          if (node.type === "paragraph") {
            const item = makeParagraph(node, true);
            const { marker: _mk, ...rest } = item;
            paragraphs.push(rest);
          } else {
            const line = body.slice(
              r.start,
              body.indexOf("\n", r.start) < 0
                ? r.end
                : Math.min(r.end, body.indexOf("\n", r.start)),
            );
            report(
              "fwmd.syntax.unsupported-markup",
              r.start,
              r.start + line.length,
              "A block marker inside a styled div must be escaped.",
              { fix: escapeFirstLine(line) },
            );
          }
        }
        conv.implicit = outerImplicit;
        const block: DivBlock = {
          kind: "div",
          style,
          props,
          paragraphs,
          range: { start: d.open.start, end: endOff },
        };
        if (divLang !== undefined) block.lang = divLang;
        if (divLang !== undefined && at.vernacular) block.via = "v";
        else if (divLang !== undefined && at.analysisClass) block.via = "a";
        if (at.dir) block.dir = at.dir;
        if (at.extra.length > 0) block.extraAttrs = at.extra;
        return [block];
      },
    });
  }

  // Tables.
  for (const t of pre.tables) {
    entries.push({
      start: t.start,
      end: t.end,
      make: () => tableBlock(t),
    });
  }

  /** Where each table cell's runs came from, so an edit of one cell writes only that cell (#419). */
  const cellExtent = (start: number, end: number) => ({ cell: [start, end] as [number, number] });
  const cellSources = new Map<Cell, ItemSource>();
  const cellRuns = (raw: string, start: number, end: number): Cell => {
    const t = raw.trim();
    // The cell's extent is what lies between its pipes; its runs' extents, when the reader knows them, sit inside it.
    const whole: ItemSource = { start, end, extents: [], ...cellExtent(start, end) };
    let runs: Cell;
    if (t === "") runs = [];
    else {
      const root = fromMarkdown(t.replace(/\t/g, " "));
      const first = root.children[0];
      if (first?.type !== "paragraph") runs = [{ text: t, ws: conv.implicit }];
      else {
        // The cell is parsed on its own: its offsets start at the cell's first non-blank character.
        conv.base = start + (raw.length - raw.trimStart().length);
        runs = conv.convert(first.children as PhrasingContent[], true);
        conv.base = 0;
        const src = conv.sources.get(runs);
        if (src) {
          cellSources.set(runs, { ...src, ...cellExtent(start, end) });
          return runs;
        }
      }
    }
    cellSources.set(runs, whole);
    return runs;
  };
  const splitRow = (a: number, b: number): { raw: string; start: number; end: number }[] => {
    const line = pre.masked.slice(a, b);
    const s = line.search(/\S/);
    if (s < 0) return [];
    let e = line.length;
    while (e > s && /\s/.test(line[e - 1] ?? "")) e--;
    const cells: { raw: string; start: number; end: number }[] = [];
    let from = s;
    let i = s;
    if (line[s] === "|") {
      from = s + 1;
      i = s + 1;
    }
    const last = line[e - 1] === "|" && line[e - 2] !== "\\" ? e - 1 : e;
    for (; i <= last; i++) {
      if (i === last || (line[i] === "|" && line[i - 1] !== "\\")) {
        cells.push({ raw: line.slice(from, i), start: a + from, end: a + i });
        from = i + 1;
      }
    }
    return cells;
  };

  const tableBlock = (t: (typeof pre.tables)[number]): Block[] => {
    if (!tableStyles) {
      report(
        "fwmd.syntax.unsupported-markup",
        t.start,
        t.end,
        "The host names no table styles, so a pipe table has no counterpart.",
      );
      return [];
    }
    const rowsRaw = t.lines.map((l) => splitRow(l.start, l.end));
    const headerCells = rowsRaw[0] ?? [];
    const delim = rowsRaw[1] ?? [];
    const delimLine = t.lines[1] as { start: number; end: number };
    if (delim.length !== headerCells.length) {
      report(
        "fwmd.table.ragged",
        delimLine.start,
        delimLine.end,
        "The delimiter row has another width than the header.",
        {
          fix: `|${"---|".repeat(headerCells.length)}`,
        },
      );
    }
    for (const c of delim) {
      if (c.raw.includes(":")) {
        const lead = c.raw.length - c.raw.trimStart().length;
        const tr = c.raw.trim();
        report(
          "fwmd.table.alignment",
          c.start + lead,
          c.start + lead + tr.length,
          "A column alignment has nowhere to be stored.",
          {
            fix: "---",
          },
        );
      }
    }
    const toCells = (cells: typeof headerCells): Cell[] =>
      cells.map((c) => cellRuns(pre.masked.slice(c.start, c.end), c.start, c.end));
    const checkTabs = (cells: typeof headerCells) => {
      for (const c of cells) {
        const rawSrc = pre.work.slice(c.start, c.end);
        if (/\t|&#(?:x0*9|0*9);/i.test(rawSrc)) {
          report("fwmd.table.tab-in-cell", c.start, c.end, "A tab inside a cell cannot be stored.");
        }
      }
    };
    checkTabs(headerCells);
    const header = toCells(headerCells);
    const rows: Cell[][] = [];
    for (let k = 2; k < rowsRaw.length; k++) {
      const cells = rowsRaw[k] ?? [];
      const l = t.lines[k] as { start: number; end: number };
      if (cells.length !== headerCells.length) {
        const text = pre.masked.slice(l.start, l.end);
        const first = text.indexOf("|");
        const lastP = text.lastIndexOf("|");
        report(
          "fwmd.table.ragged",
          l.start + (first >= 0 ? first + 1 : 0),
          l.start + (lastP > first ? lastP : text.length),
          "A row with another number of cells than the header.",
        );
      }
      checkTabs(cells);
      rows.push(toCells(cells));
    }
    return [{ kind: "table", header, rows, range: { start: t.start, end: t.end } }];
  };

  const blocks: Block[] = [];
  for (const [a, b] of deepLines) {
    entries.push({
      start: a,
      end: b,
      make: () => [
        {
          kind: "paragraph",
          runs: [{ text: text.slice(a, b), ws: conv.implicit }],
          range: { start: a, end: b },
        },
      ],
    });
  }
  entries.sort((x, y) => x.start - y.start);
  // Each entry is a stretch of the source and the blocks it made; stretches that overlap are one.
  const stretches: { start: number; end: number; first: number; count: number }[] = [];
  for (const e of entries) {
    const first = blocks.length;
    blocks.push(...e.make());
    const count = blocks.length - first;
    const last = stretches.at(-1);
    if (last && e.start < last.end) {
      last.end = Math.max(last.end, e.end);
      last.count += count;
    } else stretches.push({ start: e.start, end: e.end, first, count });
  }

  // FWMD R-L2-8: a link that reads `(2)` or `(2b)` to an id no numbered example has.
  if (exampleRefs.length > 0) {
    const known = numberExamples({ blocks }).byId;
    for (const x of exampleRefs)
      if (!known.has(x.id))
        report("fwmd.ref.unknown", x.start, x.end, `No gloss example has the id \`${x.id}\`.`);
  }

  if (inline) inlineChecks(blocks, report, entries);

  // Unnormalizable characters.
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c >= 0xfdd0 && c <= 0xfdef) || c === 0xfffe || c === 0xffff) {
      report("fwmd.text.unnormalizable", i, i + 1, "A Unicode noncharacter is kept as written.");
    }
  }

  m.findings.sort(
    (x, y) =>
      x.range.start.line - y.range.start.line || x.range.start.character - y.range.start.character,
  );
  const source: SourceMap = {
    text,
    eol,
    bom,
    frontMatterEnd: fm.bodyStart,
    frontMatterJson: JSON.stringify(fm.frontMatter),
    exampleRefs: exampleRefs.map((x) => ({ id: x.id, ...x.link })),
    segments: stretches.map((t) => ({
      start: t.start,
      end: t.end,
      blocks: blocks.slice(t.first, t.first + t.count).map((b) => JSON.stringify(b)),
      items: blocks
        .slice(t.first, t.first + t.count)
        .flatMap((b) =>
          b.kind === "table"
            ? [...b.header, ...b.rows.flat()].map((cell) => cellSources.get(cell) ?? null)
            : itemsOf(b).map((it) => conv.sources.get(it.runs) ?? null),
        ),
    })),
  };
  const doc: FwmdDocument = {
    frontMatter: fm.frontMatter,
    analysis,
    vernacular,
    blocks,
    findings: m.findings,
  };
  if (!inline) doc.source = source;
  return doc;
}

/** The old `::: {.interlinear}` head, which has no alias (it is reported, and the div is an ordinary one). */
const isInterlinearHead = (head: string): boolean =>
  head === "interlinear" || /^\{[^}]*\.interlinear[\s}]/.test(head);

/** An empty paragraph's marker `[]{.empty ...}` that is the whole paragraph. */
function emptyMarker(
  pre: Prepass,
  start: number,
  end: number,
  report: (id: string, start: number, end: number, message: string) => void,
): { attrs: AttrBlock } | null {
  const s = pre.masked.slice(start, end);
  if (s.length < 2) return null;
  const open = pre.tokens.get(s[0] ?? "")?.[0];
  const closeCh = s[1] ?? "";
  const close = pre.tokens.get(closeCh)?.[0];
  if (open?.kind !== "open" || close?.kind !== "close" || !close.attrs) return null;
  if (!close.attrs.items.some((i) => i.kind === "class" && i.name === "empty")) return null;
  const rest = s
    .slice(2)
    .split("")
    .filter((c) => c !== pre.filler)
    .join("");
  if (rest.trim() !== "") {
    report(
      "fwmd.syntax.unsupported-markup",
      close.attrs.start + 1,
      close.attrs.end - 1,
      "The empty-paragraph marker must be the whole paragraph.",
    );
    return null;
  }
  pre.tokens.get(s[0] ?? "")?.shift();
  pre.tokens.get(closeCh)?.shift();
  return { attrs: close.attrs };
}

function inlineChecks(
  blocks: Block[],
  report: (id: string, start: number, end: number, message: string) => void,
  entries: { start: number; end: number }[],
): void {
  if (blocks.length === 1 && blocks[0]?.kind === "paragraph") return;
  let seenParagraph = false;
  for (const b of blocks) {
    const r = b.range ?? { start: 0, end: 0 };
    if (b.kind === "paragraph" && !seenParagraph) {
      seenParagraph = true;
      continue;
    }
    report("fwmd.field.block-syntax", r.start, r.end, "A field is one paragraph of inline text.");
  }
  void entries;
}
