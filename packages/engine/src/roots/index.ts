export {
  type Accepted,
  type AcceptItem,
  type AcceptTarget,
  acceptRoots,
  recordFingerprint,
  removeRootInFile,
  restoreRootInFile,
  updateRootInFile,
} from "./accept.ts";
export {
  candidateKey,
  compareCandidates,
  groupCandidates,
  type RootCandidate,
  type RootWord,
  type WordProposal,
} from "./candidates.ts";
export {
  addRoot,
  emptyDocument,
  encodeSignature,
  guidFromEntryId,
  isClassSignature,
  lexiconContent,
  type NewRoot,
  newEntryId,
  normalizeDocument,
  nowDate,
  parseLexiconDocument,
  posFeature,
  posSignature,
  removeRoot,
  restoreRoot,
  serializeLexiconDocument,
  toWire,
  updateRoot,
  validateLexiconDocument,
} from "./document.ts";
export {
  type ClassChoice,
  classPickerFromCatalog,
  classPickerFromIndex,
  classText,
  UNCHECKED_NOTE,
} from "./picker.ts";
export { type ProposeOptions, type ProposeOutcome, proposeStems, STEMS_CHUNK } from "./propose.ts";
export {
  checkAgainstProject,
  type GrammarCatalog,
  type InactiveRoot,
  type ProjectCheck,
  type ReconciliationReport,
  reconcile,
} from "./reconcile.ts";
export { inactiveNotice, inactiveReason, mapLexicon, refusalNotice } from "./report.ts";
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
