// The live preview: one decoration set from the syntax tree, the selection and the host's config. Markup is hidden
// where the caret is not (Obsidian's rule: the caret's line, or the caret's block, shows its source).
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  type Range,
  StateEffect,
  StateField,
  type Text,
  type Transaction,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { GDR_TABLE_STYLES, type GlossBlock, numberExamples, parse } from "@vern/fwmd";
import { effectiveConfig, type LiveConfig, liveConfig } from "./config.ts";
import { queryResults } from "./queries.ts";
import { divLook, spanLook } from "./spans.ts";
import { EntityWidget, FieldEdge, FrontMatterCard, GuideBlockWidget } from "./widgets.tsx";

const hidden = Decoration.replace({});
const syntax = Decoration.mark({ class: "cm-fw-syntax" });

/** Whether the editor has focus: a page nobody is typing in shows no source line at all. */
export const setFocused = StateEffect.define<boolean>();
export const focused = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setFocused)) return e.value;
    return value;
  },
});

/** The line numbers each selection range touches, as inclusive [first, last] pairs; none while unfocused. */
function selectedLines(state: EditorState): [number, number][] {
  if (!state.field(focused)) return [];
  return state.selection.ranges.map((r) => [
    state.doc.lineAt(r.from).number,
    state.doc.lineAt(r.to).number,
  ]);
}

const touches = (doc: Text, lines: [number, number][], from: number, to: number): boolean => {
  const a = doc.lineAt(from).number;
  const b = doc.lineAt(Math.min(to, doc.length)).number;
  return lines.some(([x, y]) => x <= b && y >= a);
};

const NUMERIC_REF = /&#(?:[xX]([0-9a-fA-F]+)|([0-9]+));/g;
/** A character reference's text stays in the source, in left-to-right order whatever script surrounds it. */
const entityMark = Decoration.mark({ class: "cm-fw-entity-src" });

const MOTIF_FENCES = new Set(["motif-query", "motif-claim", "motif-show"]);
/** The info string of a gloss fence: `{.gloss #id}` (FWMD R-L2). */
const GLOSS_INFO = /^\{[^}]*\.gloss[\s}]/;

interface Fence {
  from: number;
  to: number;
  attrs: string;
}

/** Pairs `:::` lines: a fence with attributes opens, a bare one closes (the format has no nesting). */
function pairFences(fences: Fence[]): { open: Fence; close: Fence | undefined }[] {
  const out: { open: Fence; close: Fence | undefined }[] = [];
  let open: Fence | undefined;
  for (const f of fences) {
    if (!open) {
      open = f;
    } else if (f.attrs === "") {
      out.push({ open, close: f });
      open = undefined;
    } else {
      out.push({ open, close: undefined });
      open = f;
    }
  }
  if (open) out.push({ open, close: undefined });
  return out;
}

/** Milliseconds a rebuild may spend finishing the parse: the whole 1,650-line sample parses in about 45 ms. */
const PARSE_BUDGET_MS = 150;

/** The gloss numbers of a document text, by the configuration that read it: a caret move keeps the same text, so it costs no parse. */
const labelCache = new WeakMap<Text, Map<string, Map<number, string>>>();

export function buildDecorations(state: EditorState): DecorationSet {
  // The editor's own parse runs in idle time and stops at the viewport; a preview that hides markup must see every block.
  const tree = ensureSyntaxTree(state, state.doc.length, PARSE_BUDGET_MS) ?? syntaxTree(state);
  const cfg = effectiveConfig(state);
  const doc = state.doc;
  const lines = selectedLines(state);
  const out: Range<Decoration>[] = [];
  const fences: Fence[] = [];
  const covered: [number, number][] = [];
  /** A node a widget has already replaced (a node that merely starts there, like the document, is not). */
  const isCovered = (from: number, to: number) => covered.some(([a, b]) => from >= a && to <= b);
  const lineDeco = (cls: string, from: number, to: number) => {
    for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++)
      out.push(Decoration.line({ class: cls }).range(doc.line(n).from));
  };

  /** A fence's text with the indent of its opening line taken off every line (a fence in a list item sits under the item's text). */
  const fenceSource = (from: number, to: number): string => {
    const open = doc.lineAt(from);
    const pad = /^[ \t]*/.exec(open.text.slice(0, from - open.from))?.[0] ?? "";
    const text = doc.sliceString(from, to);
    if (pad === "") return text;
    return text
      .split("\n")
      .map((l, i) => (i > 0 && l.startsWith(pad) ? l.slice(pad.length) : l))
      .join("\n");
  };

  /** The number of each gloss fence, by the line it opens on, from one parse of the whole document (the Guide view's numbering). */
  let glossLabels: Map<number, string> | undefined;
  const glossLabel = (at: number): string | undefined => {
    const cacheKey = `${cfg.vernacular}\u0000${cfg.analysis}`;
    glossLabels ??= labelCache.get(doc)?.get(cacheKey);
    if (!glossLabels) {
      glossLabels = new Map();
      const perDoc = labelCache.get(doc) ?? new Map<string, Map<number, string>>();
      perDoc.set(cacheKey, glossLabels);
      labelCache.set(doc, perDoc);
      const text = doc.toString();
      const parsed = parse(text, {
        tableStyles: GDR_TABLE_STYLES,
        vernacular: cfg.vernacular,
        analysis: cfg.analysis,
      });
      const n = numberExamples(parsed);
      const lineOf = (offset: number | undefined) =>
        offset === undefined ? undefined : doc.lineAt(Math.min(offset, doc.length)).number;
      const put = (g: GlossBlock, label: string | undefined) => {
        const line = lineOf(g.range?.start);
        if (label !== undefined && line !== undefined) glossLabels?.set(line, label);
      };
      parsed.blocks.forEach((b, i) => {
        if (b.kind === "gloss") put(b, n.blocks[i]);
        else if (b.kind === "example")
          b.children.forEach((c, k) => {
            const letter = n.members[i]?.[k];
            if (c.kind === "gloss" && letter && n.blocks[i]) put(c, `${n.blocks[i]}${letter}`);
          });
        else if (b.kind === "list")
          for (const it of b.items) for (const g of it.glosses ?? []) put(g, n.inItems.get(g));
      });
    }
    return glossLabels.get(doc.lineAt(at).number);
  };

  /** A gloss fence with the caret in it is source: the fence lines dimmed, each tier's marker marked and its text in the tier's language. */
  const glossSource = (from: number, to: number) => {
    const first = doc.lineAt(from).number;
    const last = doc.lineAt(to).number;
    lineDeco("cm-fw-div-src", from, doc.line(first).to);
    for (let n = first + 1; n <= last; n++) {
      const ln = doc.line(n);
      const m = /^(\\([A-Za-z]{2})(?:-(\S*))?)([ \t]+)(.*)$/.exec(ln.text);
      if (!m) {
        if (/^(`{3,}|~{3,})\s*$/.test(ln.text)) lineDeco("cm-fw-div-src", ln.from, ln.to);
        continue;
      }
      const marker = m[1] ?? "";
      out.push(syntax.range(ln.from, ln.from + marker.length));
      const tag = m[3] ?? (["tx", "mb"].includes(m[2] ?? "") ? cfg.vernacular : cfg.analysis);
      if (tag === "" || ln.from + marker.length + (m[4] ?? "").length >= ln.to) continue;
      const look = spanLook(`{lang=${tag}}`, cfg);
      const spec: Record<string, string> = { class: look.classes.join(" ") };
      if (look.style) spec.style = look.style;
      if (look.lang) spec.lang = look.lang;
      if (look.dir) spec.dir = look.dir;
      out.push(
        Decoration.mark({ attributes: spec }).range(
          ln.from + marker.length + (m[4] ?? "").length,
          ln.to,
        ),
      );
    }
  };

  /** Numeric references in [from, to): the character they name off the caret's line, the source (isolated) on it. */
  const references = (from: number, to: number, shown: boolean) => {
    for (const m of doc.sliceString(from, to).matchAll(NUMERIC_REF)) {
      const code = m[1] !== undefined ? Number.parseInt(m[1], 16) : Number.parseInt(m[2] ?? "", 10);
      if (!(code > 0 && code <= 0x10ffff) || (code >= 0xd800 && code <= 0xdfff)) continue;
      const a = from + (m.index ?? 0);
      const b = a + m[0].length;
      out.push(
        shown
          ? entityMark.range(a, b)
          : Decoration.replace({ widget: new EntityWidget(code) }).range(a, b),
      );
    }
  };

  // The lines between a div's fences (none when the fences are adjacent or the div is unclosed).
  const bodyLines = (cls: string, open: Fence, close: Fence | undefined) => {
    if (close && close.from > open.to + 1) lineDeco(cls, open.to + 1, close.from - 1);
  };

  // Pass 1: block-level constructs whose widgets replace their source, and the div fences.
  tree.iterate({
    enter(node) {
      switch (node.name) {
        case "FrontMatter": {
          if (!touches(doc, lines, node.from, node.to)) {
            out.push(
              Decoration.replace({
                widget: new FrontMatterCard(doc.sliceString(node.from, node.to)),
                block: true,
              }).range(node.from, node.to),
            );
            covered.push([node.from, node.to]);
          } else lineDeco("cm-fw-frontmatter-src", node.from, node.to);
          return false;
        }
        case "DivFence": {
          const attr = node.node.getChild("DivAttributes");
          fences.push({
            from: node.from,
            to: node.to,
            attrs: attr ? doc.sliceString(attr.from, attr.to) : "",
          });
          return false;
        }
        case "FencedCode": {
          const info = node.node.getChild("CodeInfo");
          const kind = info ? doc.sliceString(info.from, info.to).trim() : "";
          if (GLOSS_INFO.test(kind)) {
            if (!touches(doc, lines, node.from, node.to)) {
              out.push(
                Decoration.replace({
                  widget: new GuideBlockWidget(
                    fenceSource(node.from, node.to),
                    cfg,
                    "gloss",
                    undefined,
                    glossLabel(node.from),
                  ),
                  block: true,
                }).range(node.from, node.to),
              );
              covered.push([node.from, node.to]);
            } else glossSource(node.from, node.to);
            return false;
          }
          if (MOTIF_FENCES.has(kind) && !touches(doc, lines, node.from, node.to)) {
            out.push(
              Decoration.replace({
                widget: new GuideBlockWidget(
                  doc.sliceString(node.from, node.to),
                  cfg,
                  "fence",
                  kind === "motif-query"
                    ? state.field(queryResults).get(doc.lineAt(node.from).number - 1)
                    : undefined,
                ),
                block: true,
              }).range(node.from, node.to),
            );
            covered.push([node.from, node.to]);
          }
          return false;
        }
        case "Table": {
          if (!touches(doc, lines, node.from, node.to)) {
            out.push(
              Decoration.replace({
                widget: new GuideBlockWidget(doc.sliceString(node.from, node.to), cfg, "table"),
                block: true,
              }).range(node.from, node.to),
            );
            covered.push([node.from, node.to]);
          }
          return false;
        }
      }
      return undefined;
    },
  });

  for (const { open, close } of pairFences(fences)) {
    if (isCovered(open.from, open.to)) continue;
    const end = close?.to ?? open.to;
    const fieldMatch = /field=([A-Za-z-]+)/.exec(open.attrs);
    if (fieldMatch) {
      const field = fieldMatch[1] ?? "";
      bodyLines(`cm-fw-field-body cm-fw-field-${field}`, open, close);
      if (!touches(doc, lines, open.from, open.to))
        out.push(
          Decoration.replace({ widget: new FieldEdge("open", field), block: true }).range(
            open.from,
            open.to,
          ),
        );
      else lineDeco("cm-fw-div-src", open.from, open.to);
      if (close) {
        if (!touches(doc, lines, close.from, close.to))
          out.push(
            Decoration.replace({ widget: new FieldEdge("close", field), block: true }).range(
              close.from,
              close.to,
            ),
          );
        else lineDeco("cm-fw-div-src", close.from, close.to);
      }
    } else {
      // A styled div (`custom-style=`): the fences stay, dimmed, because the style is the author's to see.
      lineDeco("cm-fw-div-src", open.from, open.to);
      if (close) lineDeco("cm-fw-div-src", close.from, close.to);
      bodyLines("cm-fw-div-body", open, close);
      // A language div (FWMD R-L1-1): its lines carry the language, the direction and the font.
      const look = divLook(open.attrs, cfg);
      if ((look.lang || look.dir) && close && close.from > open.to + 1) {
        const attributes: Record<string, string> = {};
        if (look.lang) attributes.lang = look.lang;
        if (look.dir) attributes.dir = look.dir;
        if (look.style) attributes.style = look.style;
        for (let n = doc.lineAt(open.to + 1).number; n <= doc.lineAt(close.from - 1).number; n++)
          out.push(Decoration.line({ attributes }).range(doc.line(n).from));
      }
    }
  }

  // Pass 2: inline constructs and headings, outside what a widget replaced.
  tree.iterate({
    enter(node) {
      if (isCovered(node.from, node.to)) return false;
      const onCaret = () => touches(doc, lines, node.from, node.to);
      switch (node.name) {
        case "ATXHeading1":
        case "ATXHeading2":
        case "ATXHeading3":
        case "ATXHeading4":
        case "ATXHeading5":
        case "ATXHeading6": {
          lineDeco(`cm-fw-h${node.name.slice(-1)}`, node.from, node.from);
          const mark = node.node.getChild("HeaderMark");
          if (mark && !onCaret()) out.push(hidden.range(mark.from, Math.min(mark.to + 1, node.to)));
          else if (mark) out.push(syntax.range(mark.from, mark.to));
          return undefined;
        }
        case "BracketedSpan": {
          const attrs = node.node.getChild("Attributes");
          if (!attrs) return false;
          const look = spanLook(doc.sliceString(attrs.from, attrs.to), cfg);
          const spec: Record<string, string> = { class: look.classes.join(" ") };
          if (look.style) spec.style = look.style;
          if (look.lang) spec.lang = look.lang;
          if (look.dir) spec.dir = look.dir;
          if (attrs.from > node.from + 2)
            out.push(Decoration.mark({ attributes: spec }).range(node.from + 1, attrs.from - 1));
          references(node.from + 1, attrs.from - 1, onCaret());
          if (onCaret()) {
            out.push(syntax.range(node.from, node.from + 1));
            out.push(syntax.range(attrs.from - 1, node.to));
          } else {
            out.push(hidden.range(node.from, node.from + 1));
            out.push(hidden.range(attrs.from - 1, node.to));
          }
          return false;
        }
        case "Link": {
          const marks = node.node.getChildren("LinkMark");
          const url = node.node.getChild("URL");
          const open = marks[0];
          const close = marks[1];
          if (!open || !close) return undefined;
          let end = node.to;
          const after = node.node.nextSibling;
          if (after?.name === "Attributes" && after.from === node.to) end = after.to;
          out.push(
            Decoration.mark({
              class: "cm-fw-link",
              attributes: url ? { title: doc.sliceString(url.from, url.to) } : {},
            }).range(open.to, close.from),
          );
          if (touches(doc, lines, node.from, end)) {
            out.push(syntax.range(open.from, open.to));
            out.push(syntax.range(close.from, end));
          } else {
            out.push(hidden.range(open.from, open.to));
            out.push(hidden.range(close.from, end));
          }
          return false;
        }
        case "Emphasis":
        case "StrongEmphasis": {
          out.push(
            Decoration.mark({
              class: node.name === "Emphasis" ? "cm-fw-em" : "cm-fw-strong",
            }).range(node.from, node.to),
          );
          const on = onCaret();
          for (const m of node.node.getChildren("EmphasisMark"))
            out.push((on ? syntax : hidden).range(m.from, m.to));
          return undefined;
        }
        case "Entity":
          references(node.from, node.to, onCaret());
          return false;
        case "QuoteMark":
        case "ListMark":
          out.push(syntax.range(node.from, node.to));
          return false;
        case "Attributes": {
          // Attributes not taken by a span or a link (an image's): dim, never hidden.
          out.push(syntax.range(node.from, node.to));
          return false;
        }
      }
      return undefined;
    },
  });
  return Decoration.set(out, true);
}

/** What the preview has spent rebuilding decorations; read by the browser harness. */
export const liveStats = { rebuilds: 0, lastMs: 0, maxMs: 0, totalMs: 0 };

function timedBuild(state: EditorState): DecorationSet {
  const t0 = performance.now();
  const set = buildDecorations(state);
  const ms = performance.now() - t0;
  liveStats.rebuilds++;
  liveStats.lastMs = ms;
  liveStats.totalMs += ms;
  liveStats.maxMs = Math.max(liveStats.maxMs, ms);
  return set;
}

/** Recompute only when the document, the config or the caret's lines change. Needs `liveConfig` before it. */
export const livePreview: Extension = [
  StateField.define<{ set: DecorationSet; key: string }>({
    create(state) {
      return { set: timedBuild(state), key: keyOf(state) };
    },
    update(value, tr) {
      const key = keyOf(tr.state);
      const config =
        tr.startState.field(liveConfig) !== tr.state.field(liveConfig) ||
        tr.startState.field(queryResults) !== tr.state.field(queryResults) ||
        tr.startState.field(focused) !== tr.state.field(focused);
      if (!tr.docChanged && !config && key === value.key && !treeChanged(tr)) return value;
      return { set: timedBuild(tr.state), key };
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.set),
  }),
];

const keyOf = (state: EditorState): string =>
  selectedLines(state)
    .map((l) => l.join("-"))
    .join(",");

// The parse is incremental and may finish after the edit: a new tree means new decorations.
const treeChanged = (tr: Transaction): boolean =>
  syntaxTree(tr.startState) !== syntaxTree(tr.state);
