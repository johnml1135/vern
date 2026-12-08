import { parseFrontMatter } from "@vern/fwmd";

const FRONT_MATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

/** `[a, b]`, `a, b` or `a`, with optional quotes; empty items dropped. */
function tags(value: string): string[] {
  const inner = value.trim().replace(/^\[/, "").replace(/\]$/, "");
  return inner
    .split(",")
    .map((t) => t.trim().replace(/^(["'])(.*)\1$/, "$2"))
    .filter((t) => t !== "");
}

/**
 * File-level languages (L21, O18): the per-file setting where the format has one. An fwmd file
 * (`.fw.md`) names its vernacular writing system in front matter, mapped to the writing system's
 * language tag. Plain Markdown front matter may carry `languages: [a, b]` (ordered) or `lang: a`.
 * Other formats declare theirs as markup (xml:lang, USFM `\id`), which the extractors already read.
 * Absent means "not declared".
 */
export function fileLanguages(path: string, text: string): readonly string[] | undefined {
  const lower = path.toLowerCase();
  if (lower.endsWith(".fw.md")) {
    const fm = parseFrontMatter(text.replace(/\r\n/g, "\n")).frontMatter;
    if (!fm?.vernacular) return undefined;
    return [fm.writingSystems[fm.vernacular]?.lang ?? fm.vernacular];
  }
  if (!lower.endsWith(".md") && !lower.endsWith(".markdown")) return undefined;
  const block = FRONT_MATTER.exec(text)?.[1];
  if (block === undefined) return undefined;
  for (const key of ["languages", "lang", "language"]) {
    const m = new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(block);
    const found = m ? tags(m[1] ?? "") : [];
    if (found.length > 0) return found;
  }
  return undefined;
}
