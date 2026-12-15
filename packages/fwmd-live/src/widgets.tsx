// Block widgets of the live preview. The gloss, table and query cards are the Guide preview's own React
// components (packages/ui GuideView) rendered from a one-block document, so the two views cannot drift.

import { type EditorView, WidgetType } from "@codemirror/view";
import { GDR_TABLE_STYLES, type GlossBlock, parse } from "@vern/fwmd";
import { GuideView } from "@vern/ui/guide-view";
import type { GuideQueryResult } from "@vern/ui/host";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { LiveConfig } from "./config.ts";
import { type GlossDefaults, glossElement, plainGloss } from "./gloss-dom.ts";

const roots = new WeakMap<HTMLElement, Root>();

/** What building the cards has cost since the page opened; read by the browser harness. */
export const cardStats = {
  built: 0,
  totalMs: 0,
  maxMs: 0,
  /** Of the above, the gloss cards alone. */
  glossBuilt: 0,
  glossMs: 0,
};

/** A gloss fence, a pipe table or a `motif-*` fence drawn by the Guide preview's components. */
export class GuideBlockWidget extends WidgetType {
  readonly source: string;
  readonly config: LiveConfig;
  readonly kind: string;
  /** The live result of a `motif-query` fence, from the host's Guide runner. */
  readonly query: GuideQueryResult | undefined;
  /** The number the whole document gives a gloss (`2`, or `2b` in a group); undefined for anything else. */
  readonly label: string | undefined;
  constructor(
    source: string,
    config: LiveConfig,
    kind: string,
    query?: GuideQueryResult,
    label?: string,
  ) {
    super();
    this.label = label;
    this.source = source;
    this.config = config;
    this.kind = kind;
    this.query = query;
  }

  eq(other: GuideBlockWidget): boolean {
    return (
      other.source === this.source &&
      other.config === this.config &&
      other.label === this.label &&
      // A fresh run answers with new objects; only a changed result redraws the card.
      JSON.stringify(other.query) === JSON.stringify(this.query)
    );
  }

  toDOM(): HTMLElement {
    const t0 = performance.now();
    const dom = this.build();
    const ms = performance.now() - t0;
    cardStats.built++;
    cardStats.totalMs += ms;
    cardStats.maxMs = Math.max(cardStats.maxMs, ms);
    if (this.kind === "gloss") {
      cardStats.glossBuilt++;
      cardStats.glossMs += ms;
    }
    return dom;
  }

  private build(): HTMLElement {
    const dom = document.createElement("div");
    dom.className = `cm-fw-block cm-fw-block-${this.kind}`;
    const defaults = { vernacular: this.config.vernacular, analysis: this.config.analysis };
    // A gloss is plain DOM (#360): a React root per card, and the parser's full pass over the one fence, made a scroll
    // over a long Guide a run of long tasks.
    const plain = this.kind === "gloss" ? plainGloss(this.source, defaults) : undefined;
    if (plain) return this.glossCard(dom, plain, defaults);
    const parsed = parse(this.source, { tableStyles: GDR_TABLE_STYLES, ...defaults });
    const only = parsed.blocks[0];
    // A gloss with a problem the reader reports (the preview adds a note, which only the component draws) keeps the component.
    if (
      only?.kind === "gloss" &&
      parsed.blocks.length === 1 &&
      !parsed.findings.some((f) => f.severity === "error" || f.id.startsWith("fwmd.export."))
    )
      return this.glossCard(dom, only, defaults);
    const root = createRoot(dom);
    roots.set(dom, root);
    // Synchronous: CodeMirror measures the widget right after toDOM, and an async React render would be 0 px high.
    flushSync(() =>
      root.render(
        <GuideView
          numbered={false}
          firstLabel={this.label}
          document={{
            ...parsed,
            frontMatter: { fwmd: 1, writingSystems: this.config.writingSystems },
          }}
          // The widget is a one-block document: its query, when it has one, is block 0.
          {...(this.query ? { queries: [{ ...this.query, block: 0 }] } : {})}
        />,
      ),
    );
    return dom;
  }

  /** The preview's wrapper (an article holding the one block) around the plain-DOM gloss. */
  private glossCard(dom: HTMLElement, block: GlossBlock, defaults: GlossDefaults): HTMLElement {
    const article = document.createElement("article");
    article.className = "vern-guide";
    article.setAttribute("aria-label", "Guide");
    const wrap = document.createElement("div");
    wrap.className = "vern-guide-block";
    wrap.setAttribute("data-block", "0");
    wrap.append(glossElement(block, defaults, this.config.writingSystems, this.label));
    article.append(wrap);
    dom.append(article);
    return dom;
  }

  destroy(dom: HTMLElement): void {
    roots.get(dom)?.unmount();
    roots.delete(dom);
  }

  get estimatedHeight(): number {
    return this.kind === "gloss" ? 110 : this.kind === "table" ? 90 : 70;
  }

  /** Let the editor place the caret from a click: the block then shows its source. */
  ignoreEvent(): boolean {
    return false;
  }
}

/** The key/value lines of a front matter block, as a small card. Plain DOM: it is only a summary. */
export class FrontMatterCard extends WidgetType {
  readonly source: string;
  constructor(source: string) {
    super();
    this.source = source;
  }
  eq(other: FrontMatterCard): boolean {
    return other.source === this.source;
  }
  toDOM(): HTMLElement {
    const dom = document.createElement("div");
    dom.className = "cm-fw-card cm-fw-frontmatter-card";
    const rows = this.source
      .split("\n")
      .slice(1, -1)
      .filter((l) => /^[A-Za-z_][\w-]*:/.test(l))
      .map((l) => {
        const i = l.indexOf(":");
        return [
          l.slice(0, i),
          l
            .slice(i + 1)
            .trim()
            .replace(/^"|"$/g, ""),
        ] as const;
      });
    const record = rows.find(([k]) => k === "record")?.[1];
    const head = document.createElement("div");
    head.className = "cm-fw-card-title";
    head.textContent = record ? `Guide record ${record.split("/").pop()}` : "File properties";
    dom.append(head);
    const dl = document.createElement("dl");
    for (const [k, v] of rows) {
      if (k === "record" || v === "") continue;
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.append(dt, dd);
    }
    dom.append(dl);
    return dom;
  }
  get estimatedHeight(): number {
    return 70;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

/** The opening or closing line of a `::: {field=...}` card. */
export class FieldEdge extends WidgetType {
  readonly edge: "open" | "close";
  readonly field: string;
  constructor(edge: "open" | "close", field: string) {
    super();
    this.edge = edge;
    this.field = field;
  }
  eq(other: FieldEdge): boolean {
    return other.edge === this.edge && other.field === this.field;
  }
  toDOM(): HTMLElement {
    const dom = document.createElement("div");
    dom.className = `cm-fw-field-edge cm-fw-field-${this.edge}`;
    if (this.edge === "open") dom.textContent = this.field;
    return dom;
  }
  get estimatedHeight(): number {
    return this.edge === "open" ? 26 : 6;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

/** Puts the caret at the widget's start so a click on a card opens its source. */
export function focusSource(view: EditorView, dom: HTMLElement): void {
  view.dispatch({ selection: { anchor: view.posAtDOM(dom) }, scrollIntoView: true });
  view.focus();
}

/** A numeric character reference (`&#x20;`, `&#x200B;`) drawn as the character it names; invisible ones as a faint dot. */
export class EntityWidget extends WidgetType {
  readonly code: number;
  constructor(code: number) {
    super();
    this.code = code;
  }
  eq(other: EntityWidget): boolean {
    return other.code === this.code;
  }
  toDOM(): HTMLElement {
    const dom = document.createElement("span");
    const ch = String.fromCodePoint(this.code);
    const invisible = /^[\p{Cf}\p{Cc}]$/u.test(ch);
    dom.className = invisible ? "cm-fw-entity cm-fw-entity-invisible" : "cm-fw-entity";
    dom.textContent = invisible ? "\u00B7" : ch;
    dom.title = `U+${this.code.toString(16).toUpperCase().padStart(4, "0")}`;
    return dom;
  }
}

/** A list marker (`-`, `*`, `+`) drawn as a bullet; the text keeps the marker. */
export class BulletWidget extends WidgetType {
  eq(other: BulletWidget): boolean {
    return other instanceof BulletWidget;
  }
  toDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "cm-fw-bullet";
    dom.setAttribute("aria-hidden", "true");
    dom.textContent = "•";
    return dom;
  }
}

/** A fence line that is hidden (a `custom-style` div's): a block with no height, so the line is gone from the page. */
export class HiddenFence extends WidgetType {
  eq(other: HiddenFence): boolean {
    return other instanceof HiddenFence;
  }
  toDOM(): HTMLElement {
    const dom = document.createElement("div");
    dom.className = "cm-fw-fence-hidden";
    dom.setAttribute("aria-hidden", "true");
    return dom;
  }
  get estimatedHeight(): number {
    return 0;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

/**
 * A local file path that may be drawn: relative to the document or, with a leading `/`, to a folder the host named.
 * Anything with a scheme (`http:`, `file:`, `data:`) or starting `//` is refused: the page never fetches a remote address.
 */
export function localPicturePath(url: string): string | undefined {
  const t = url.trim().replace(/^<|>$/g, "");
  if (t === "" || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(t) || t.startsWith("//") || t.includes("\\"))
    return undefined;
  return t.replace(/^\/+/, "");
}

/** Asks the host where a picture's file is; the host refuses a real path outside the workspace. */
export type PictureLookup = (path: string) => Promise<{ uri?: string; note?: string }>;

/** A picture (`![alt](path)`) as an image the host located; text stays the markup. Plain DOM, no React root. */
export class PictureWidget extends WidgetType {
  readonly alt: string;
  readonly path: string;
  readonly lookup: PictureLookup;
  constructor(alt: string, path: string, lookup: PictureLookup) {
    super();
    this.alt = alt;
    this.path = path;
    this.lookup = lookup;
  }
  eq(other: PictureWidget): boolean {
    return other.alt === this.alt && other.path === this.path && other.lookup === this.lookup;
  }
  toDOM(): HTMLElement {
    const dom = document.createElement("span");
    dom.className = "cm-fw-picture";
    const refuse = (note: string) => {
      dom.replaceChildren();
      dom.classList.add("cm-fw-picture-missing");
      dom.textContent = `${note}${this.alt ? ` (${this.alt})` : ""}`;
    };
    this.lookup(this.path).then(
      (found) => {
        if (!found.uri) return refuse(found.note ?? `Picture not found: ${this.path}`);
        const img = document.createElement("img");
        img.alt = this.alt;
        img.title = this.alt;
        img.decoding = "async";
        img.addEventListener("error", () => refuse(`Picture not found: ${this.path}`));
        img.src = found.uri;
        dom.append(img);
      },
      () => refuse(`Picture not found: ${this.path}`),
    );
    return dom;
  }
  get estimatedHeight(): number {
    return 120;
  }
  ignoreEvent(): boolean {
    return false;
  }
}
