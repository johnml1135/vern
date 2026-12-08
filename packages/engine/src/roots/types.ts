/**
 * PanGloss `LexiconDocument` (schema 1), as defined in pg-lexicon at the pinned tag
 * (`runtime.rs`, `store.rs`, `signature.rs`). Field names are the on-disk names: the document is
 * camelCase except `ClassSignature`, which PanGloss serialises with snake_case keys.
 */
export const LEXICON_SCHEMA_VERSION = 1;

export interface RootsError {
  code: string;
  message: string;
  details?: unknown;
}
export type RootsResult<T> = { ok: true; value: T } | { ok: false; error: RootsError };

export interface AuthoredRef {
  id: string;
  label: string;
}

export interface CanonicalFeature {
  feature: AuthoredRef;
  value: { symbolic: AuthoredRef[] } | { complex: CanonicalFeature[] };
}

/** A class of stems in the grammar; `id` is `sig_` + sha256 of `canonical_encoding`. */
export interface ClassSignature {
  id: string;
  pos: AuthoredRef | null;
  features: CanonicalFeature[];
  mpr: AuthoredRef[];
  canonical_encoding: string;
  entry_count: number;
}

export type EntryAuthority =
  | "supplied"
  | { suppliedOverride: { officialEntryId: string; note: string | null } };

export type ValidationState =
  | "active"
  | { inactive: { diagnostics: string[] } }
  | { superseded: { officialEntryId: string } };

export interface SuppliedEntry {
  /** `pgl_` + 22 base64url characters (128 bits). */
  id: string;
  stem: string;
  gloss: string;
  /** Sorted, unique `sig_` ids, each mapped in the document's `signatures`. */
  signatures: string[];
  /** UTC `yyyy-MM-dd HH:mm:ss.fff`. */
  dateCreated: string;
  dateModified: string;
  authority: EntryAuthority;
  state: ValidationState;
}

export interface LexiconDocument {
  schemaVersion: number;
  grammarName: string;
  sourceGrammarFingerprint: string;
  glossLanguage: string | null;
  /** Mappings for the signatures that entries reference, sorted by id. */
  signatures: ClassSignature[];
  /** Sorted by id. */
  entries: SuppliedEntry[];
}
