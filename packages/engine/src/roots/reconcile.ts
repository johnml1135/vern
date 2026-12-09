import type { AuthoredRef, ClassSignature, LexiconDocument, RootsResult } from "./types.ts";

/** What the current grammar offers: its name, fingerprint and `ClassCatalog` signatures. */
export interface GrammarCatalog {
  grammarName: string;
  fingerprint: string;
  signatures: readonly ClassSignature[];
}

export interface InactiveRoot {
  id: string;
  stem: string;
  missingSignatures: AuthoredRef[];
}

export interface ReconciliationReport {
  /** The document was written against this exact grammar fingerprint. */
  exactMatch: boolean;
  active: number;
  /** Entries with at least one class the grammar no longer has (PanGloss marks them inactive). */
  inactive: InactiveRoot[];
}

/**
 * Compare a document to the current grammar. As in PanGloss's import (`runtime.rs`), a single
 * missing class makes the whole entry inactive. PanGloss's other verdicts (`invalidShape`,
 * superseded by an official entry) need the grammar and are not visible here. Never edits the document.
 */
export function reconcile(
  doc: LexiconDocument,
  catalog: GrammarCatalog,
): RootsResult<ReconciliationReport> {
  if (doc.grammarName !== catalog.grammarName) {
    return {
      ok: false,
      error: {
        code: "grammar_name_mismatch",
        message: "the roots file belongs to another grammar",
      },
    };
  }
  const live = new Set(catalog.signatures.map((s) => s.id));
  const labels = new Map(doc.signatures.map((s) => [s.id, s.pos?.label ?? s.id]));
  const report: ReconciliationReport = {
    exactMatch: doc.sourceGrammarFingerprint === catalog.fingerprint,
    active: 0,
    inactive: [],
  };
  for (const e of doc.entries) {
    const missing = e.signatures.filter((s) => !live.has(s));
    const row = {
      id: e.id,
      stem: e.stem,
      missingSignatures: missing.map((id) => ({ id, label: labels.get(id) ?? id })),
    };
    if (missing.length > 0) report.inactive.push(row);
    else report.active++;
  }
  return { ok: true, value: report };
}

export interface ProjectCheck {
  /** Entries whose every class is a part of speech the project has. This says nothing about the grammar. */
  inProject: number;
  /** Entries with a part-of-speech class the project lacks. */
  notInProject: InactiveRoot[];
  /** Entries with a feature or MPR class: the project's parts of speech cannot confirm those. */
  unchecked: number;
}

/** A class named only by its part of speech: the `__pos__` feature and no MPR. */
const posOnly = (s: ClassSignature) =>
  s.mpr.length === 0 && s.features.length === 1 && s.features[0]?.feature.id === "__pos__";

/**
 * What can be said without the grammar's ClassCatalog (PanGloss #915): whether each entry's
 * part-of-speech classes exist in the project. It does not say an entry is usable or inactive,
 * and it checks neither the grammar name nor the fingerprint, since the document has no
 * independent value to compare them with. Never edits the document.
 */
export function checkAgainstProject(
  doc: LexiconDocument,
  projectSignatures: readonly ClassSignature[],
): ProjectCheck {
  const have = new Set(projectSignatures.map((s) => s.id));
  const byId = new Map(doc.signatures.map((s) => [s.id, s]));
  const out: ProjectCheck = { inProject: 0, notInProject: [], unchecked: 0 };
  for (const e of doc.entries) {
    const missing: AuthoredRef[] = [];
    let rich = false;
    for (const id of e.signatures) {
      const s = byId.get(id);
      if (s && !posOnly(s)) rich = true;
      else if (!have.has(id)) missing.push({ id, label: s?.pos?.label ?? id });
    }
    if (missing.length > 0)
      out.notInProject.push({ id: e.id, stem: e.stem, missingSignatures: missing });
    else if (rich) out.unchecked++;
    else out.inProject++;
  }
  return out;
}
