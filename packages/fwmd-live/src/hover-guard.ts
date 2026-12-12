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

/** Tags that can overlay or redirect the page, or load anything: dropped with their content. */
const DROP = new Set([
  "SCRIPT",
  "STYLE",
  "LINK",
  "META",
  "BASE",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "FORM",
  "INPUT",
  "BUTTON",
  "TEXTAREA",
  "SELECT",
  "SVG",
  "MATH",
  "IMG",
  "VIDEO",
  "AUDIO",
  "TEMPLATE",
]);
const KEEP_ATTRS = new Set(["class", "title", "lang", "dir", "colspan", "rowspan", "align"]);

/**
 * The host's hover is `markdown.api.render` of every hover provider's contents, which includes other extensions' and
 * words from the file. The page's CSP stops script and remote loads; this removes what the CSP leaves: `<style>` (which
 * `style-src 'unsafe-inline'` allows), forms, `style` attributes that position over the UI, links that are not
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
        if (DROP.has(el.tagName.toUpperCase())) continue;
        const copy = doc.createElement(el.tagName.toLowerCase());
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          if (KEEP_ATTRS.has(name)) copy.setAttribute(name, attr.value);
          else if (
            name === "href" &&
            el.tagName.toUpperCase() === "A" &&
            /^https?:/i.test(attr.value.trim())
          )
            copy.setAttribute("href", attr.value.trim());
        }
        if (el.tagName.toUpperCase() === "A") {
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
