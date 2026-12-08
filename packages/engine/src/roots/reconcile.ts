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
  /** Entries none of whose classes exist in the grammar any more. */
  inactive: InactiveRoot[];
  /** Entries that lost some classes but keep at least one. */
  partial: InactiveRoot[];
}

/**
 * Compare a document to the current grammar. An entry stays active while any of its classes exists
 * (PanGloss's rule); it is inactive when none does. Never edits the document.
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
    partial: [],
  };
  for (const e of doc.entries) {
    const missing = e.signatures.filter((s) => !live.has(s));
    const row = {
      id: e.id,
      stem: e.stem,
      missingSignatures: missing.map((id) => ({ id, label: labels.get(id) ?? id })),
    };
    if (missing.length === e.signatures.length) report.inactive.push(row);
    else {
      report.active++;
      if (missing.length > 0) report.partial.push(row);
    }
  }
  return { ok: true, value: report };
}
