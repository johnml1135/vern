import type { Span } from "@vern/extract";

/** Where a span's language set came from, in precedence order (O18, L21). */
export type LanguageSource = "markup" | "file" | "folder" | "config" | "default";

export interface ResolvedLanguages {
  /** Ordered: the first language wins when several accept a word (O24). Never empty. */
  readonly languages: readonly string[];
  readonly source: LanguageSource;
}

/** Declared sources for one file. Each list is ordered; an empty or absent list means "not declared". */
export interface LanguageSources {
  /** File level: front matter or a per-file setting. */
  readonly file?: readonly string[];
  /** Already looked up in the folder map, see `lookupFolderLanguages`. */
  readonly folder?: readonly string[];
  /** Ordered `languages` from the merged `pangloss.config` (src/config). */
  readonly config?: readonly string[];
  /** Last resort, the project default. */
  readonly default: string;
}

function dedupe(languages: readonly string[]): string[] {
  return [...new Set(languages)];
}

/**
 * Picks the first declared source that has any language: markup (the span's own `languages`),
 * then file, folder map, config, default. Sources are not merged; the winner keeps its order.
 *
 * A span marked vernacular with no language of its own (`{.v}` in a file that names no vernacular, #245) skips the
 * file level, which for a `.fw.md` is the analysis language it is not in, and so takes the folder map, then the
 * config, then the project's default vernacular. A vernacular the file's front matter names is still markup, and
 * wins over all of them.
 */
export function resolveSpanLanguages(
  span: Pick<Span, "languages" | "vernacular">,
  sources: LanguageSources,
): ResolvedLanguages {
  const steps: [LanguageSource, readonly string[] | undefined][] = [
    ["markup", span.languages],
    ["file", span.vernacular ? undefined : sources.file],
    ["folder", sources.folder],
    ["config", sources.config],
  ];
  for (const [source, languages] of steps) {
    if (languages && languages.length > 0) return { languages: dedupe(languages), source };
  }
  return { languages: [sources.default], source: "default" };
}

const fold = (p: string, insensitive: boolean): string => {
  const norm = p
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  const dot = norm === "." ? "" : norm;
  return insensitive ? dot.toLowerCase() : dot;
};

/**
 * The language map (L21): longest matching folder prefix wins, whole segments only. Paths use `/` or
 * `\\`, relative to the workspace folder; the key `""` (or `.`) matches everything. Case-insensitive
 * on Windows, where the file system is.
 */
export function lookupFolderLanguages(
  map: Readonly<Record<string, readonly string[]>>,
  path: string,
  caseInsensitive: boolean = process.platform === "win32",
): readonly string[] | undefined {
  const norm = fold(path, caseInsensitive);
  let best: { len: number; languages: readonly string[] | undefined } | undefined;
  for (const [key, languages] of Object.entries(map)) {
    const folder = fold(key, caseInsensitive);
    const hit = folder === "" || norm === folder || norm.startsWith(`${folder}/`);
    if (hit && (best === undefined || folder.length > best.len))
      best = { len: folder.length, languages };
  }
  return best?.languages;
}
