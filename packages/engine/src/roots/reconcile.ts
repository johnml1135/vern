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
