// A port of the FWMD standard's conformance/normalize.py (the same pinned commit as the fixtures): HTML is compared on
// structure, text and lang/dir/class/id/href/style only. Test support; the rules are the standard's, not vern's.

const VOID = new Set(["br", "hr", "img", "input", "meta", "link"]);
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const DROP_TAGS = new Set(["colgroup"]);

const decode = (s: string): string =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number.parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const escapeText = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

export function normalizeHtml(html: string): string {
  const out: string[] = [];
  const kept: string[] = [];
  let pre = 0;
  const token =
    /<(\/?)([A-Za-z][A-Za-z0-9]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|<!--[\s\S]*?-->|[^<]+|</g;
  for (const m of html.matchAll(token)) {
    const [whole, close, rawTag, rawAttrs] = m;
    if (rawTag === undefined) {
      if (whole.startsWith("<!--")) continue;
      if (pre > 0) {
        kept.push(escapeText(decode(whole)));
        out.push(`\uE001${kept.length - 1}\uE001`);
      } else out.push(escapeText(decode(whole)));
      continue;
    }
    const tag = rawTag.toLowerCase();
    if (close) {
      if (DROP_TAGS.has(tag) || VOID.has(tag)) continue;
      out.push(`</${tag}>`);
      if (tag === "pre") pre--;
      continue;
    }
    if (DROP_TAGS.has(tag)) continue;
    const attrs = new Map<string, string>();
    for (const a of (rawAttrs ?? "").matchAll(
      /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g,
    )) {
      const k = (a[1] ?? "").toLowerCase();
      let v = decode(a[2] ?? a[3] ?? a[4] ?? "");
      if (k === "data-pos") continue;
      if (HEADINGS.has(tag) && k === "id") continue;
      if (tag === "ol" && k === "type" && v === "1") continue;
      if (k === "class") {
        v = v.split(/\s+/).filter(Boolean).sort().join(" ");
        if (!v || (tag === "tr" && ["header", "odd", "even"].includes(v))) continue;
      }
      if (k === "style") v = v.trim().replace(/;$/, "").replace(/\s+/g, " ");
      attrs.set(k, v);
    }
    const text = [...attrs]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
      .join("");
    out.push(`<${tag}${text}>`);
    if (tag === "pre") pre++;
  }
  let s = out.join("").replace(/\s+/g, " ");
  const block = "(?:p|div|table|thead|tbody|tr|th|td|ul|ol|li|blockquote|h[1-6]|hr|pre)";
  s = s.replace(new RegExp(`\\s+(?=</?${block}[ >/])`, "g"), "");
  s = s.replace(new RegExp(`(</?${block}(?: [^>]*)?>)\\s+`, "g"), "$1");
  s = s.replace(/(<\/(?:p|div|table|tr|ul|ol|li|pre|blockquote|h[1-6])>)/g, "$1\n");
  s = s.replace(/(<(?:table|tr|ul|ol|div|p|li|pre|h[1-6]|blockquote)(?: [^>]*)?>)/g, "\n$1");
  s = `${s
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .join("\n")}\n`;
  return s.replace(/\uE001(\d+)\uE001/g, (_, i: string) => kept[Number(i)] ?? "");
}
