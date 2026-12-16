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
  type TransactionSpec,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  type Panel,
  showPanel,
  ViewPlugin,
} from "@codemirror/view";
import { scanAttributes } from "@vern/fwmd";
import { effectiveConfig, type LiveConfig, liveConfig } from "./config.ts";
import { glossLabels } from "./labels.ts";
import { pictureLookup } from "./picture.ts";
import { queryResults } from "./queries.ts";
import { divLook, spanLook } from "./spans.ts";
import {
  BulletWidget,
  EntityWidget,
  FieldEdge,
  FrontMatterCard,
  GuideBlockWidget,
  HiddenFence,
  localPicturePath,
  PictureWidget,
} from "./widgets.ts";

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

interface Fence {
  from: number;
  to: number;
  attrs: string;
}

/** The `custom-style` of a div's attribute block, or undefined when it has none or an empty one. */
function styleName(attrs: string): string | undefined {
  const block = scanAttributes(attrs, 0, attrs.length);
  const value = block.items.find((i) => i.kind === "pair" && i.name === "custom-style")?.value;
  return value === undefined || value.trim() === "" ? undefined : value;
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
/** Lines kept decorated beyond the lines on screen, each side. */
const MARGIN_LINES = 150;
/** How far a div fence is looked for beyond the window, so a field that crosses the window's edge is paired. */
const FENCE_SCAN_LINES = 2000;

/** The part of the document that has decorations: [from, to) in document positions. */
export interface DecoWindow {
  from: number;
  to: number;
}

/** A line that is a div fence: `null` for no, `"open"` with attributes, `"close"` bare. */
function fenceKind(text: string): "open" | "close" | null {
  if (!text.startsWith(":::")) return null;
  return text.replace(/^:+\s*/, "").trim() === "" ? "close" : "open";
}

/**
 * The window of `lines` lines either side of the visible range, widened so no div is cut: a field's fences are
 * paired from the text, so a window that starts inside a field starts at its opening fence and one that ends
 * inside it ends at its closing fence (looking no further than FENCE_SCAN_LINES).
 */
export function windowAround(
  doc: Text,
  from: number,
  to: number,
  margin = MARGIN_LINES,
): DecoWindow {
  const first = Math.max(1, doc.lineAt(from).number - margin);
  const last = Math.min(doc.lines, doc.lineAt(Math.min(to, doc.length)).number + margin);
  let a = first;
  for (let n = first; n >= Math.max(1, first - FENCE_SCAN_LINES); n--) {
    const kind = fenceKind(doc.line(n).text);
    if (kind === "close") break;
    if (kind === "open") {
      a = n;
      break;
    }
  }
  let b = last;
  for (let n = last; n <= Math.min(doc.lines, last + FENCE_SCAN_LINES); n++) {
    const kind = fenceKind(doc.line(n).text);
    if (kind === "open") break;
    if (kind === "close") {
      b = n;
      break;
    }
  }
  return { from: doc.line(a).from, to: doc.line(b).to };
}

/** The window that covers the first lines: what an editor shows before it has a view to ask. */
const initialWindow = (doc: Text): DecoWindow => windowAround(doc, 0, 0);

/**
 * The decorations for `win` (the whole document when omitted). `partial` is true when the syntax tree did not reach
 * the end of the window within the budget: what is decorated is right, what lies beyond the tree is still source.
 */
export function buildDecorations(
  state: EditorState,
  win?: DecoWindow,
  budgetMs = PARSE_BUDGET_MS,
): { set: DecorationSet; partial: boolean } {
  const doc0 = state.doc;
  const range = win ?? { from: 0, to: doc0.length };
  // The editor's own parse runs in idle time and stops at the viewport; a preview that hides markup must see its window.
  const p0 = performance.now();
  let tree = ensureSyntaxTree(state, range.to, budgetMs);
  liveStats.parseMs += performance.now() - p0;
  const partial = tree === null;
  tree ??= syntaxTree(state);
  const reach = Math.min(range.to, tree.length);
  const cfg = effectiveConfig(state);
  const lookup = state.facet(pictureLookup);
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

  /** The number of the gloss fence that opens on this line, as the host numbered it (a list that is carried through edits, never parsed here). */
  const glossLabel = (at: number): string | undefined =>
    (state.field(glossLabels, false) ?? new Map<number, string>()).get(doc.lineAt(at).number - 1);

  /**
   * A gloss fence with the caret in it is source: the fence lines dimmed, each tier's marker marked and its text in the
   * tier's language, read from the tree's GlossTier nodes (the tag typed after the marker, else the vernacular for
   * `\tx` and `\mb`, the analysis language for the rest).
   */
  const glossSource = (fence: ReturnType<typeof syntaxTree>["topNode"]) => {
    const first = doc.lineAt(fence.from).number;
    const last = doc.lineAt(fence.to).number;
    for (const n of [first, last]) lineDeco("cm-fw-div-src", doc.line(n).from, doc.line(n).to);
    for (let tier = fence.firstChild; tier; tier = tier.nextSibling) {
      if (tier.name !== "GlossTier") continue;
      const marker = tier.getChild("TierMarker");
      const text = tier.getChild("TierText");
      if (!marker) continue;
      out.push(syntax.range(marker.from, marker.to));
      if (!text) continue;
      const tagNode = tier.getChild("TierTag");
      const kind = doc.sliceString(marker.from + 1, marker.to);
      const tag = tagNode
        ? doc.sliceString(tagNode.from, tagNode.to)
        : ["tx", "mb"].includes(kind)
          ? cfg.vernacular
          : cfg.analysis;
      const look = spanLook(`{lang=${tag}}`, cfg);
      const spec: Record<string, string> = { class: look.classes.join(" ") };
      if (look.style) spec.style = look.style;
      if (look.lang) spec.lang = look.lang;
      if (look.dir) spec.dir = look.dir;
      out.push(Decoration.mark({ attributes: spec }).range(text.from, text.to));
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
    from: range.from,
    to: reach,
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
        case "GlossFence": {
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
          } else glossSource(node.node);
          return false;
        }
        case "FencedCode": {
          const info = node.node.getChild("CodeInfo");
          const kind = info ? doc.sliceString(info.from, info.to).trim() : "";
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
      // A styled div (`custom-style=`): the fences are hidden, and show as source on the caret's line like other markup.
      // Any other div (a language div) keeps its fences, dimmed.
      const styled = /(^|[\s{])custom-style=/.test(open.attrs);
      const name = styled ? styleName(open.attrs) : undefined;
      for (const f of close ? [open, close] : [open]) {
        if (styled && !touches(doc, lines, f.from, f.to))
          out.push(
            Decoration.replace({
              widget: new HiddenFence(f === open ? name : undefined),
              block: true,
            }).range(doc.lineAt(f.from).from, f.to),
          );
        else lineDeco("cm-fw-div-src", f.from, f.to);
      }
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
    from: range.from,
    to: reach,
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
        case "ListMark": {
          // A bullet list's `-`, `*` or `+` is drawn as a bullet off the caret's line; the text keeps the marker.
          const mark = doc.sliceString(node.from, node.to);
          if (/^[-*+]$/.test(mark) && !onCaret())
            out.push(Decoration.replace({ widget: new BulletWidget() }).range(node.from, node.to));
          else out.push(syntax.range(node.from, node.to));
          return false;
        }
        case "QuoteMark":
          out.push(syntax.range(node.from, node.to));
          return false;
        case "Image": {
          // A picture is drawn from a local file only; any address with a scheme stays source (nothing is fetched).
          const marks = node.node.getChildren("LinkMark");
          const url = node.node.getChild("URL");
          const altFrom = marks[0]?.to;
          const altTo = marks[1]?.from;
          if (!url || altFrom === undefined || altTo === undefined) return undefined;
          const path = localPicturePath(doc.sliceString(url.from, url.to));
          let end = node.to;
          const after = node.node.nextSibling;
          if (after?.name === "Attributes" && after.from === node.to) end = after.to;
          if (path === undefined || lookup === undefined || touches(doc, lines, node.from, end))
            return undefined;
          const alt = doc.sliceString(altFrom, altTo).replace(/\\([\\`*_{}[\]()#+\-.!])/g, "$1");
          out.push(
            Decoration.replace({ widget: new PictureWidget(alt, path, lookup) }).range(
              node.from,
              end,
            ),
          );
          covered.push([node.from, end]);
          return false;
        }
        case "Attributes": {
          // Attributes not taken by a span or a link (an image's): dim, never hidden.
          out.push(syntax.range(node.from, node.to));
          return false;
        }
      }
      return undefined;
    },
  });
  return { set: Decoration.set(out, true), partial };
}

/** What the preview has spent rebuilding decorations; read by the browser harness. */
export const liveStats = {
  rebuilds: 0,
  lastMs: 0,
  maxMs: 0,
  totalMs: 0,
  /** Of totalMs, what the parse took (the rest is the decoration pass). */
  parseMs: 0,
  partialRebuilds: 0,
};

/** The editor tells the preview which part of the document to decorate (see `windowWatcher`). */
export const setWindow = StateEffect.define<DecoWindow>();
/** Ask for another rebuild: the parse was cut short by its budget and may now reach further. */
const retryParse = StateEffect.define<null>();

interface Preview {
  set: DecorationSet;
  key: string;
  window: DecoWindow;
  /** The tree did not cover the window when this was built. */
  partial: boolean;
}

function timedBuild(state: EditorState, window: DecoWindow, key: string): Preview {
  const t0 = performance.now();
  const { set, partial } = buildDecorations(state, window);
  const ms = performance.now() - t0;
  liveStats.rebuilds++;
  if (partial) liveStats.partialRebuilds++;
  liveStats.lastMs = ms;
  liveStats.totalMs += ms;
  liveStats.maxMs = Math.max(liveStats.maxMs, ms);
  return { set, key, window, partial };
}

const previewField = StateField.define<Preview>({
  create(state) {
    return timedBuild(state, initialWindow(state.doc), keyOf(state));
  },
  update(value, tr) {
    const key = keyOf(tr.state);
    let window = value.window;
    if (tr.docChanged)
      window = { from: tr.changes.mapPos(window.from, -1), to: tr.changes.mapPos(window.to, 1) };
    let moved = false;
    let retry = false;
    for (const e of tr.effects) {
      if (e.is(setWindow)) {
        window = e.value;
        moved = true;
      } else if (e.is(retryParse)) retry = true;
    }
    const config =
      tr.startState.field(liveConfig) !== tr.state.field(liveConfig) ||
      tr.startState.field(queryResults) !== tr.state.field(queryResults) ||
      tr.startState.field(glossLabels, false) !== tr.state.field(glossLabels, false) ||
      tr.startState.field(focused) !== tr.state.field(focused);
    if (!tr.docChanged && !config && !moved && !retry && key === value.key && !treeChanged(tr))
      return value;
    return timedBuild(tr.state, window, key);
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.set),
});

/** Whether the viewport has come near enough to the edge of the decorated window (or left it) for the window to move. */
export function windowNeedsMove(
  doc: Text,
  vp: { from: number; to: number },
  w: DecoWindow,
): boolean {
  const lineNo = (pos: number) => doc.lineAt(Math.min(pos, doc.length)).number;
  const nearStart = w.from > 0 && lineNo(vp.from) - lineNo(w.from) < MARGIN_LINES / 3;
  const nearEnd = w.to < doc.length && lineNo(w.to) - lineNo(vp.to) < MARGIN_LINES / 3;
  return nearStart || nearEnd || vp.from < w.from || vp.to > w.to;
}

/** The decorated window of a state. */
export const windowOf = (state: EditorState): DecoWindow => state.field(previewField).window;

/**
 * The transaction of a reveal (a Problems click): the caret at `position`, the decorated window moved to the target in
 * the same transaction as the scroll, so the window never moves after the scroll and changes the heights around the
 * line it scrolled to (#424).
 */
export function revealSpec(
  state: EditorState,
  position: { line: number; character: number },
): TransactionSpec {
  const line = state.doc.line(Math.min(position.line + 1, state.doc.lines));
  const at = line.from + Math.min(position.character, line.length);
  return {
    selection: { anchor: at },
    effects: [
      setWindow.of(windowAround(state.doc, line.from, line.to)),
      EditorView.scrollIntoView(at, { y: "center" }),
    ],
  };
}

/**
 * Keeps the decorated window around what is on screen: when the viewport nears the window's edge the window is
 * moved (the view cannot dispatch while it updates, so after the update). While the parse is partial, tries again
 * a moment later so the preview catches up without waiting for a keystroke.
 */
const windowWatcher = ViewPlugin.define((view) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    timer = undefined;
    const p = view.state.field(previewField);
    const { doc } = view.state;
    if (windowNeedsMove(doc, view.viewport, p.window)) {
      view.dispatch({
        effects: setWindow.of(windowAround(doc, view.viewport.from, view.viewport.to)),
      });
    } else if (p.partial) {
      view.dispatch({ effects: retryParse.of(null) });
    }
  };
  const schedule = () => {
    if (timer === undefined)
      timer = setTimeout(check, view.state.field(previewField).partial ? 60 : 0);
  };
  return {
    update(u) {
      const p = u.state.field(previewField);
      if (u.viewportChanged || u.docChanged || p.partial) schedule();
    },
    destroy() {
      if (timer !== undefined) clearTimeout(timer);
    },
  };
});

/** A note under the page while the preview is still reading a very large document. */
const partialNote = showPanel.from(previewField, (p): ((view: EditorView) => Panel) | null =>
  p.partial
    ? () => {
        const dom = document.createElement("div");
        dom.className = "cm-fw-partial-note";
        dom.setAttribute("role", "status");
        dom.textContent =
          "Still reading this large document: the preview is partial, and parts below show their source until it finishes.";
        return { dom };
      }
    : null,
);

/** Recompute only when the document, the config, the caret's lines or the window change. Needs `liveConfig` before it. */
export const livePreview: Extension = [previewField, windowWatcher, partialNote];

const keyOf = (state: EditorState): string =>
  selectedLines(state)
    .map((l) => l.join("-"))
    .join(",");

// The parse is incremental and may finish after the edit: a new tree means new decorations.
const treeChanged = (tr: Transaction): boolean =>
  syntaxTree(tr.startState) !== syntaxTree(tr.state);
