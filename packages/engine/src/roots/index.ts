export {
  addRoot,
  emptyDocument,
  encodeSignature,
  guidFromEntryId,
  type NewRoot,
  newEntryId,
  normalizeDocument,
  nowDate,
  parseLexiconDocument,
  posFeature,
  posSignature,
  serializeLexiconDocument,
  validateLexiconDocument,
} from "./document.ts";
export {
  type ClassChoice,
  classPickerFromCatalog,
  classPickerFromIndex,
  UNCHECKED_NOTE,
} from "./picker.ts";
export {
  checkAgainstProject,
  checkSemanticFingerprint,
  type GrammarCatalog,
  type InactiveRoot,
  type ProjectCheck,
  type ReconciliationReport,
  reconcile,
  type SemanticCheck,
} from "./reconcile.ts";
export {
  fieldWorksLocationProblem,
  readRoots,
  rootsPath,
  rootsRevision,
  type WriteOptions,
  writeRoots,
} from "./store.ts";
export type * from "./types.ts";
export { LEXICON_SCHEMA_VERSION } from "./types.ts";
