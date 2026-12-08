// Host side of the Guide's example checks (#14): wires the engine and the project index into the
// pure checks of @vern/fwmd. Read only; nothing here writes a Guide or a project. No `vscode` import.
import type { PanGlossEngine } from "@vern/engine";
import type { ProjectIndex } from "@vern/fieldworks";
import { checkInterlinears, type FwmdDocument, type GuideChecks } from "@vern/fwmd";

const key = (s: string) => s.normalize("NFC").toLowerCase().replace(/[-=~]/g, "").trim();

const indexes = new WeakMap<object, (m: string) => boolean>();

/**
 * Every form of every lexical entry (lexeme form, citation form, headword, allomorphs, in any writing
 * system), compared without hyphens, equals signs or case as Motif does (ADR 0005 D10). Built once per index.
 */
export function lexiconForms(
  index: Pick<ProjectIndex, "entryIds" | "entry">,
): (m: string) => boolean {
  const cached = indexes.get(index);
  if (cached) return cached;
  const forms = new Set<string>();
  for (const id of index.entryIds()) {
    const e = index.entry(id);
    if (!e) continue;
    for (const ms of [e.headword, e.citationForm, e.lexemeForm, ...e.allomorphs.map((a) => a.form)])
      for (const v of Object.values(ms ?? {})) forms.add(key(v));
  }
  const known = (m: string) => forms.has(key(m));
  indexes.set(index, known);
  return known;
}

export function runGuideChecks(
  doc: FwmdDocument,
  engine: Pick<PanGlossEngine, "analyze"> | undefined,
  index: Pick<ProjectIndex, "entryIds" | "entry"> | undefined,
): Promise<GuideChecks> {
  return checkInterlinears(doc, {
    ...(engine ? { analyze: (w: string) => engine.analyze(w, { detail: "full" }) } : {}),
    ...(index ? { knownForm: lexiconForms(index) } : {}),
  });
}
