// A workaround for CodeMirror 6.44's hover timer, and what the page does with a host's hover HTML.
import { type EditorView, ViewPlugin } from "@codemirror/view";

type Coords = { x: number; y: number };
interface HasPosAtCoords {
  posAtCoords(coords: Coords, precise?: boolean): number | null;
}

/**
 * CodeMirror's hover timer fires 300 ms after the pointer rests, and it can fire while the document view is still
 * catching up with a viewport change (a scroll lands on lines the view has not drawn yet, which a Guide's block
 * widgets make likely). `posAtCoords` then reads a line the view does not have and throws
 * "Cannot read properties of null (reading 'length')" from `scanTile`, inside the timer, so the tooltip never shows
 * and the page logs an error. "No position under the pointer" is the true answer for that instant, so the hover gets
 * null; the next pointer move asks again against the settled view. Selection drags pass `precise: false` and keep
 * the original behaviour (they need a number, and are never asked mid-scroll). Remove this when CodeMirror's
 * `scanTile` handles a line it has not drawn.
 */
export function guardPosAtCoords(view: HasPosAtCoords): void {
  const original = view.posAtCoords.bind(view);
  view.posAtCoords = (coords: Coords, precise?: boolean) => {
    if (precise === false) return original(coords, false);
    try {
      return original(coords);
    } catch {
      return null;
    }
  };
}

export const safeHoverPosition = ViewPlugin.define((view: EditorView) => {
  guardPosAtCoords(view as unknown as HasPosAtCoords);
  return {};
});

/** The tags the hover renders (analysis tables, Markdown). Any other tag is unwrapped: its text stays, the tag goes. */
const ALLOWED_TAGS = new Set([
  "P",
  "BR",
  "HR",
  "STRONG",
  "EM",
  "B",
  "I",
  "CODE",
  "PRE",
  "SPAN",
  "DIV",
  "A",
  "UL",
  "OL",
  "LI",
  "TABLE",
  "THEAD",
  "TBODY",
  "TR",
  "TH",
  "TD",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
]);
/** Tags whose content is not text for a reader (code, styles, fallbacks): dropped with their content, not unwrapped. */
const DROP_WITH_CONTENT = new Set([
  "SCRIPT",
  "FORM",
  "BUTTON",
  "INPUT",
  "IMG",
  "LINK",
  "META",
  "BASE",
  "STYLE",
  "TEMPLATE",
  "NOSCRIPT",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "TEXTAREA",
  "SELECT",
  "SVG",
  "MATH",
  "TITLE",
  "HEAD",
  "AUDIO",
  "VIDEO",
  "CANVAS",
  "DIALOG",
]);
/** No `class`: a foreign hover must not name the page's own classes (cm-tooltip, cm-lintRange) to restyle its chrome. */
const KEEP_ATTRS: Record<string, ReadonlySet<string>> = {
  TD: new Set(["colspan", "rowspan", "align"]),
  TH: new Set(["colspan", "rowspan", "align"]),
};
const COMMON_ATTRS: ReadonlySet<string> = new Set(["title", "lang", "dir"]);

/**
 * The host's hover is `markdown.api.render` of every hover provider's contents, which includes other extensions' and
 * words from the file. The page's CSP stops script and remote loads; this removes what the CSP leaves: every tag the hover does not render (an allow-list; `<style>`, which
 * `style-src 'unsafe-inline'` allows, forms and the like are among them), `style` attributes that position over the UI, links that are not
 * http(s), event handlers and anything with a URL to load. Text, emphasis, code, lists, tables and plain links stay.
 */
export function sanitizeHoverHtml(html: string, doc: Document = document): DocumentFragment {
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const out = doc.createDocumentFragment();
  const walk = (from: Node, into: Node) => {
    for (const node of Array.from(from.childNodes)) {
      if (node.nodeType === 3) {
        into.appendChild(doc.createTextNode(node.textContent ?? ""));
      } else if (node.nodeType === 1) {
        const el = node as Element;
        const tag = el.tagName.toUpperCase();
        if (DROP_WITH_CONTENT.has(tag)) continue;
        if (!ALLOWED_TAGS.has(tag)) {
          walk(el, into);
          continue;
        }
        const copy = doc.createElement(tag.toLowerCase());
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          if (COMMON_ATTRS.has(name) || KEEP_ATTRS[tag]?.has(name))
            copy.setAttribute(name, attr.value);
          else if (name === "href" && tag === "A" && /^https?:/i.test(attr.value.trim()))
            copy.setAttribute("href", attr.value.trim());
        }
        if (tag === "A") {
          copy.setAttribute("rel", "noreferrer noopener");
          copy.setAttribute("target", "_blank");
        }
        walk(el, copy);
        into.appendChild(copy);
      }
    }
  };
  walk(parsed.body, out);
  return out;
}
