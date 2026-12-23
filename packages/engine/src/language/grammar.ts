import { languageKey } from "../internal/util.ts";
/** One project the router can send spans to: the pool key (the cached copy's path) and its vernacular writing systems. */
export interface CatalogProject {
  project: string;
  /** The project's vernacular writing-system tags, from its index. */
  vernacular: readonly string[];
}

export interface GrammarChoice {
  project: string;
  /** The span language that picked it; absent when the default project stood in for an empty set. */
  language?: string;
}

/** The script subtag (four letters after the language, before any private `x`), lowercased; undefined when the tag has none. */
const script = (tag: string): string | undefined => {
  const parts = tag.toLowerCase().split("-");
  const x = parts.indexOf("x");
  return parts.slice(1, x < 0 ? undefined : x).find((t) => /^[a-z]{4}$/.test(t));
};

const exact = (tag: string, catalog: readonly CatalogProject[]): CatalogProject[] => {
  const t = tag.toLowerCase();
  return catalog.filter((p) => p.vernacular.some((v) => v.toLowerCase() === t));
};

/** Same language (`languageKey`), but never across scripts: sr-Latn is not sr-Cyrl. A tag without a script may match either. */
const byPrimary = (tag: string, catalog: readonly CatalogProject[]): CatalogProject[] => {
  const sc = script(tag);
  return catalog.filter((p) =>
    p.vernacular.some((v) => {
      const vs = script(v);
      return languageKey(v) === languageKey(tag) && !(sc && vs && sc !== vs);
    }),
  );
};

/**
 * The project for a span (#21). Walks the span's ordered languages (the first is its primary, O24)
 * and takes the first one (exact tags across the whole set first, then same-language matches (`languageKey`), never across scripts) a project's vernacular writing systems include; when several projects
 * include it, the default project if it is one of them, else the first in catalog order. An empty
 * language set goes to the default project. A set that no project matches has no choice: the span
 * is skipped (not sent to the default project, whose grammar does not know the language).
 */
export function chooseGrammar(
  languages: readonly string[],
  catalog: readonly CatalogProject[],
  defaultProject?: string,
): GrammarChoice | undefined {
  if (languages.length === 0) return defaultProject ? { project: defaultProject } : undefined;
  // An exact tag anywhere in the set beats a same-language match on an earlier language.
  for (const match of [exact, byPrimary]) {
    for (const language of languages) {
      const found = match(language, catalog);
      const pick = found.find((p) => p.project === defaultProject) ?? found[0];
      if (pick) return { project: pick.project, language };
    }
  }
  return undefined;
}

/**
 * A test for whether a span's languages count for a project with these vernacular writing systems:
 * the same rule as `chooseGrammar` over that one project (same-language match, never across
 * scripts; an empty set counts, as it goes to the default project).
 */
export function vernacularMatcher(
  vernacular: readonly string[],
): (l: readonly string[]) => boolean {
  const only = "vernacular";
  const catalog = [{ project: only, vernacular }];
  return (languages) =>
    languages.length > 0 && chooseGrammar(languages, catalog, only) !== undefined;
}

/** The tag, among a project's vernacular writing systems, that stands for a span language: the exact tag, else the same language (`languageKey`), never across scripts. */
export function vernacularTagFor(
  language: string,
  vernacular: readonly string[],
): string | undefined {
  const only = [{ project: "p", vernacular }];
  const hit = exact(language, only).length > 0 || byPrimary(language, only).length > 0;
  if (!hit) return undefined;
  const t = language.toLowerCase();
  const sc = script(language);
  return (
    vernacular.find((v) => v.toLowerCase() === t) ??
    vernacular.find((v) => {
      const vs = script(v);
      return languageKey(v) === languageKey(language) && !(sc && vs && sc !== vs);
    })
  );
}
