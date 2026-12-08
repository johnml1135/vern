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
  /**
   * Ordered `languages` from the resolved config.
   * TODO(#29): read this from packages/engine/src/config once it lands; callers inject it until then.
   */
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
 */
export function resolveSpanLanguages(
  span: Pick<Span, "languages">,
  sources: LanguageSources,
): ResolvedLanguages {
  const steps: [LanguageSource, readonly string[] | undefined][] = [
    ["markup", span.languages],
    ["file", sources.file],
    ["folder", sources.folder],
    ["config", sources.config],
  ];
  for (const [source, languages] of steps) {
    if (languages && languages.length > 0) return { languages: dedupe(languages), source };
  }
  return { languages: [sources.default], source: "default" };
}

/** Longest matching folder prefix wins. Paths use `/`, relative to the workspace; the key `""` matches everything. */
export function lookupFolderLanguages(
  map: Readonly<Record<string, readonly string[]>>,
  path: string,
): readonly string[] | undefined {
  const norm = path.replaceAll("\\", "/").replace(/^\.?\//, "");
  let best: string | undefined;
  for (const key of Object.keys(map)) {
    const folder = key
      .replaceAll("\\", "/")
      .replace(/^\.?\//, "")
      .replace(/\/+$/, "");
    const hit = folder === "" || norm === folder || norm.startsWith(`${folder}/`);
    if (hit && (best === undefined || folder.length > best.length)) best = folder;
  }
  if (best === undefined) return undefined;
  for (const key of Object.keys(map)) {
    if (
      key
        .replaceAll("\\", "/")
        .replace(/^\.?\//, "")
        .replace(/\/+$/, "") === best
    )
      return map[key];
  }
  return undefined;
}
