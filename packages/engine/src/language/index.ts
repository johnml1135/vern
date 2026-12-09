export {
  applyDetection,
  type Detection,
  noDetector,
  resolveSentenceLanguages,
  type SentenceDetector,
} from "./detect.ts";
export { fileLanguages } from "./file.ts";
export {
  type CatalogProject,
  chooseGrammar,
  type GrammarChoice,
  vernacularMatcher,
  vernacularTagFor,
} from "./grammar.ts";
export {
  type LanguageFile,
  type LanguageSettings,
  languageSourcesFor,
  projectDefaultLanguage,
} from "./host.ts";
export {
  type LanguageSource,
  type LanguageSources,
  lookupFolderLanguages,
  type ResolvedLanguages,
  resolveSpanLanguages,
} from "./resolve.ts";
export {
  acceptedCounts,
  assumedPrimary,
  type PrimaryLanguage,
  primaryLanguage,
  type SentenceLanguage,
  type SentenceResult,
  type SentenceWord,
} from "./share.ts";
