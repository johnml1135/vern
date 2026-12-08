export {
  addRoot,
  emptyDocument,
  guidFromEntryId,
  type NewRoot,
  newEntryId,
  normalizeDocument,
  nowDate,
  parseLexiconDocument,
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
  type GrammarCatalog,
  type InactiveRoot,
  type ReconciliationReport,
  reconcile,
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
