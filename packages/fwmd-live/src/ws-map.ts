// The project's writing systems as the page reads them: keyed by BCP 47 tag, with `direction`.
import type { ProjectWritingSystem, WritingSystem } from "@vern/fwmd";

/**
 * A FieldWorks project lists its writing systems by id with the tag as `lang` and the direction as `dir`; a Guide's
 * `writing-systems:` block is keyed by tag with `direction` (FWMD L1). The page resolves a span's tag against the
 * second shape, so the host converts once. An empty font is no font.
 */
export function pageWritingSystems(
  project: Record<string, ProjectWritingSystem>,
): Record<string, WritingSystem> {
  const out: Record<string, WritingSystem> = {};
  for (const ws of Object.values(project)) {
    if (!ws.lang) continue;
    out[ws.lang] = { direction: ws.dir, ...(ws.font ? { font: ws.font } : {}) };
  }
  return out;
}
