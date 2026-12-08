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
export { type ClassChoice, classPickerFromCatalog, classPickerFromIndex } from "./picker.ts";
export {
  type GrammarCatalog,
  type InactiveRoot,
  type ReconciliationReport,
  reconcile,
} from "./reconcile.ts";
export { readRoots, rootsPath, writeRoots } from "./store.ts";
export type * from "./types.ts";
export { LEXICON_SCHEMA_VERSION } from "./types.ts";
