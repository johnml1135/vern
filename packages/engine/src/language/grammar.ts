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

const primary = (tag: string): string => tag.toLowerCase().split("-")[0] as string;

/** Projects whose vernacular includes the tag: an exact match (case-folded) first, else by primary subtag (`id` and `id-ID`, as the search filter does). */
function projectsFor(tag: string, catalog: readonly CatalogProject[]): CatalogProject[] {
  const t = tag.toLowerCase();
  const exact = catalog.filter((p) => p.vernacular.some((v) => v.toLowerCase() === t));
  if (exact.length > 0) return exact;
  return catalog.filter((p) => p.vernacular.some((v) => primary(v) === primary(tag)));
}

/**
 * The project for a span (#21). Walks the span's ordered languages (the first is its primary, O24)
 * and takes the first one a project's vernacular writing systems include; when several projects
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
  for (const language of languages) {
    const found = projectsFor(language, catalog);
    const pick = found.find((p) => p.project === defaultProject) ?? found[0];
    if (pick) return { project: pick.project, language };
  }
  return undefined;
}
