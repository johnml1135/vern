import { fwmdFrontMatter, isFwmdFile, parseFrontMatter } from "@vern/extract";

/** Normalizes a YAML front-matter `languages`/`lang` value (array, scalar, or comma-separated scalar). */
function readTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter((v) => v !== "");
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((v) => v.trim())
      .filter((v) => v !== "");
  }
  return [];
}

/**
 * File-level languages (L21, O18, spellcheck-multilingual D2): the per-file setting where the format
 * has one. An fwmd file (`.fw.md`) has none: FWMD puts unmarked text in no language, and `.v` / `.a` / `lang=`
 * are markup the extractor reads, so its text falls to the folder map, the config and the default.
 * Plain Markdown front matter may carry `languages:` (ordered, inline or block list) or `lang:`.
 * Other formats declare theirs as markup (xml:lang, USFM `\id`). Absent means "not declared".
 */
export function fileLanguages(path: string, text: string): readonly string[] | undefined {
  const lower = path.toLowerCase();
  if (isFwmdFile(path, text)) return undefined;
  if (!lower.endsWith(".md") && !lower.endsWith(".markdown")) return undefined;
  const fm = parseFrontMatter(text);
  if (!fm) return undefined;
  for (const key of ["languages", "lang"]) {
    const found = readTags(fm[key]);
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
  if (!isFwmdFile(path, text)) return out;
  return fwmdFrontMatter(text)?.fonts ?? out;
}
