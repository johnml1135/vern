import { parseFrontMatter } from "@vern/fwmd";

const FRONT_MATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

const unquote = (t: string): string => t.trim().replace(/^(["'])(.*)\1$/, "$2");

/** `[a, b]`, `a, b` or `a`, with optional quotes; empty items dropped. */
function inlineTags(value: string): string[] {
  return value
    .trim()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map(unquote)
    .filter((t) => t !== "");
}

/** The value of a top-level key: its inline text, else the `- item` lines under it (block list). */
function keyTags(block: string, key: string): string[] {
  const lines = block.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (at < 0) return [];
  const inline = inlineTags(lines[at]?.slice(key.length + 1) ?? "");
  if (inline.length > 0) return inline;
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    const item = /^[ \t]*-[ \t]+(.*)$/.exec(l);
    if (!item) break;
    const t = unquote(item[1] ?? "");
    if (t !== "") out.push(t);
  }
  return out;
}

/**
 * File-level languages (L21, O18, spellcheck-multilingual D2): the per-file setting where the format
 * has one. An fwmd file (`.fw.md`) treats unmarked text as its ANALYSIS language (the vernacular is
 * only what `.v` / `ws=` mark, and the extractor already reads that as markup), so its file level is
 * the front matter's `analysis` writing system, mapped to its language tag; absent when it names none.
 * Plain Markdown front matter may carry `languages:` (ordered, inline or block list) or `lang:`.
 * Other formats declare theirs as markup (xml:lang, USFM `\id`). Absent means "not declared".
 */
export function fileLanguages(path: string, text: string): readonly string[] | undefined {
  const lower = path.toLowerCase();
  if (lower.endsWith(".fw.md")) {
    const fm = parseFrontMatter(text.replace(/\r\n/g, "\n")).frontMatter;
    if (!fm?.analysis) return undefined;
    return [fm.writingSystems[fm.analysis]?.lang ?? fm.analysis];
  }
  if (!lower.endsWith(".md") && !lower.endsWith(".markdown")) return undefined;
  const block = FRONT_MATTER.exec(text)?.[1];
  if (block === undefined) return undefined;
  for (const key of ["languages", "lang"]) {
    const found = keyTags(block, key);
    if (found.length > 0) return found;
  }
  return undefined;
}

/**
 * The fonts an fwmd file's front matter gives its writing systems, by writing-system id and by its `lang` (a
 * span's language tag may be either). Other formats have none; an empty `font` is no font.
 */
export function frontMatterFonts(path: string, text: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!path.toLowerCase().endsWith(".fw.md")) return out;
  const fm = parseFrontMatter(text.replace(/\r\n/g, "\n")).frontMatter;
  for (const [id, ws] of Object.entries(fm?.writingSystems ?? {})) {
    if (!ws.font) continue;
    out[id] = ws.font;
    out[ws.lang] ??= ws.font;
  }
  return out;
}
