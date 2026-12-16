// The Guide's text is drawn by markdown-it-fwmd, whose attribute syntax (`{href="..." style="..." id=...}`) lets a
// Guide set attributes the preview never meant (#318 review). Guides arrive from shared projects, so everything the
// plugin writes goes through this allow-list once, on the rendered HTML, which is the one place every route (inline,
// gloss tables, headings, table cells) ends in. Nothing is kept unless it is listed here.

import { safeHref } from "@vern/fwmd";

const TAGS = new Set([
  "p",
  "em",
  "strong",
  "s",
  "code",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "li",
  "a",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "div",
  "span",
  "br",
  "hr",
  "sup",
  "sub",
]);
const VOID = new Set(["br", "hr"]);
/** The classes the plugin itself writes (the tiers of a gloss, the example's number and letter). */
const CLASSES = new Set([
  "gloss",
  "gloss-invalid",
  "example",
  "example-member",
  "example-number",
  "example-letter",
  "tx",
  "mb",
  "ge",
  "lt",
  "ft",
  "nt",
  "ps",
  "name",
  "v",
  "a",
]);
/** Ids belong to the plugin's own example blocks (a link `[(1)](#id)` needs them); the page owns the rest. */
const ID_TAGS = new Set(["div", "pre"]);
const RESERVED_IDS = new Set(["root", "app", "body", "main"]);
/** `guid-<guid>` is the anchor of a Guide section (GuideView writes it); an author's id never takes one. */
const GUID_ANCHOR = /^guid-/i;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};
/** An attribute value as the browser will read it, so a check sees what the CSS or URL parser would see. */
function decode(s: string): string {
  return s.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi,
    (m, hex?: string, dec?: string, name?: string) => {
      const code =
        hex !== undefined
          ? Number.parseInt(hex, 16)
          : dec !== undefined
            ? Number.parseInt(dec, 10)
            : undefined;
      if (code !== undefined) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      return ENTITIES[(name ?? "").toLowerCase()] ?? m;
    },
  );
}
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A font name is data in a CSS string: no quote, backslash, bracket, semicolon or control character survives. */
export function cleanFontName(name: string): string {
  return name.replace(/["'\\;{}()<>]|\p{Cc}/gu, "").trim();
}

function style(value: string): string | undefined {
  const v = value.trim().replace(/;$/, "");
  const font = /^font-family:\s*'(.*)'$/s.exec(v);
  if (font) {
    const name = cleanFontName(font[1] ?? "");
    return name ? `font-family: '${name}'` : undefined;
  }
  return /^text-align:\s*(left|center|right)$/.test(v) ? v : undefined;
}

function attribute(
  tag: string,
  name: string,
  raw: string,
  classes: string | undefined,
): string | undefined {
  const value = decode(raw);
  switch (name) {
    case "lang":
      return /^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/.test(value) ? value : undefined;
    case "dir":
      return value === "ltr" || value === "rtl" || value === "auto" ? value : undefined;
    case "class": {
      const kept = value.split(/\s+/).filter((c) => CLASSES.has(c));
      return kept.length > 0 ? kept.join(" ") : undefined;
    }
    case "style":
      return style(value);
    case "href": {
      if (tag !== "a") return undefined;
      return /^#[A-Za-z0-9_.:-]+$/.test(value) ? value : safeHref(value);
    }
    case "id":
      return ID_TAGS.has(tag) &&
        /\bexample\b|\bgloss-invalid\b/.test(classes ?? "") &&
        /^[A-Za-z][A-Za-z0-9_.:-]*$/.test(value) &&
        !RESERVED_IDS.has(value.toLowerCase()) &&
        !GUID_ANCHOR.test(value)
        ? value
        : undefined;
    case "data-guid":
      return tag === "a" && GUID.test(value) ? value : undefined;
    case "colspan":
    case "rowspan":
      return (tag === "td" || tag === "th") && /^\d{1,3}$/.test(value) ? value : undefined;
    default:
      return undefined;
  }
}

const TOKEN =
  /<!--[\s\S]*?-->|<(\/?)([A-Za-z][A-Za-z0-9]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>|<[^>]*>?/g;
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** The HTML with only the allow-listed tags and attributes. Text is kept as the plugin escaped it. */
export function sanitiseGuideHtml(html: string): string {
  return html.replace(TOKEN, (whole, close?: string, rawTag?: string, rawAttrs?: string) => {
    if (rawTag === undefined) {
      // A comment or anything that is not a well-formed tag: its angle brackets become text.
      return whole.startsWith("<!--") ? "" : esc(whole).replace(/&quot;/g, '"');
    }
    const tag = rawTag.toLowerCase();
    if (tag === "img") {
      if (close) return "";
      const alt = /\balt\s*=\s*"([^"]*)"/i.exec(rawAttrs ?? "");
      return alt ? esc(decode(alt[1] ?? "")).replace(/&quot;/g, '"') : "";
    }
    if (!TAGS.has(tag)) return "";
    if (close) return VOID.has(tag) ? "" : `</${tag}>`;
    const found = new Map<string, string>();
    for (const m of (rawAttrs ?? "").matchAll(ATTR)) {
      const name = (m[1] ?? "").toLowerCase();
      if (!found.has(name)) found.set(name, m[2] ?? m[3] ?? m[4] ?? "");
    }
    const classValue = found.has("class")
      ? attribute(tag, "class", found.get("class") ?? "", undefined)
      : undefined;
    const out: string[] = [];
    // A link to FieldWorks data jumps to the section that carries the guid: the address is written from the guid,
    // never taken from the author, so it stays on the page.
    const guid = found.has("data-guid")
      ? attribute(tag, "data-guid", found.get("data-guid") ?? "", undefined)
      : undefined;
    for (const [name, raw] of found) {
      if (name === "href" && guid !== undefined) continue;
      const v = name === "class" ? classValue : attribute(tag, name, raw, classValue);
      if (v !== undefined) out.push(` ${name}="${esc(v)}"`);
    }
    if (guid !== undefined) out.push(` href="#guid-${esc(guid)}"`);
    return `<${tag}${out.join("")}>`;
  });
}
