// A copy of the markdown hover sanitiser's allow-list (microsoft/vscode `src/vs/base/browser/domSanitize.ts`
// `basicMarkupHtmlTags` and `markdownRenderer.ts` `allowedMarkdownHtmlAttributes`, main, 2026-12-11), so a
// test can fail when the hover emits markup VS Code would strip. Test and screenshot support only.

export const ALLOWED_TAGS: ReadonlySet<string> = new Set(
  `a abbr b bdo blockquote br caption cite code col colgroup dd del details dfn div dl dt em figcaption figure
   h1 h2 h3 h4 h5 h6 hr i img ins kbd label li mark ol p pre q rp rt ruby s samp small source span strike strong
   sub summary sup table tbody td tfoot th thead time tr tt u ul var video wbr`.split(/\s+/),
);

export const ALLOWED_ATTRS: ReadonlySet<string> = new Set(
  `align autoplay alt colspan controls draggable height href loop muted playsinline poster rowspan src target
   title type width start checked disabled value data-code data-href data-severity`.split(/\s+/),
);

/** The only `style` the sanitiser keeps, and only on a `span`. */
export const SPAN_STYLE =
  /^(color:(#[0-9a-fA-F]+|var\(--vscode(-[a-zA-Z0-9]+)+\));)?(background-color:(#[0-9a-fA-F]+|var\(--vscode(-[a-zA-Z0-9]+)+\));)?(display:inline-block;)?(border-radius:[0-9]+px;)?$/;

/** What the sanitiser would drop from `html`: unknown tags, attributes, styles and non-command, non-http links. */
export function sanitiserDrops(html: string): string[] {
  const drops: string[] = [];
  for (const m of html.matchAll(
    /<\/?([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)\s*\/?>/g,
  )) {
    const tag = (m[1] ?? "").toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) drops.push(`tag <${tag}>`);
    for (const a of (m[2] ?? "").matchAll(/([a-zA-Z-]+)(?:="([^"]*)")?/g)) {
      const name = a[1] ?? "";
      const value = a[2] ?? "";
      if (name === "style") {
        if (tag !== "span" || !SPAN_STYLE.test(value)) drops.push(`style on <${tag}>: ${value}`);
      } else if (name === "href") {
        if (!/^(https?|mailto|command):/.test(value)) drops.push(`href ${value}`);
      } else if (!ALLOWED_ATTRS.has(name)) drops.push(`attribute ${name} on <${tag}>`);
    }
  }
  // A tag the scanner could not read at all.
  const lt = (html.match(/</g) ?? []).length;
  const read = (html.match(/<\/?[a-zA-Z][^>]*>/g) ?? []).length;
  if (lt !== read) drops.push("unreadable markup");
  return drops;
}
