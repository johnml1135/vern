export {
  applyDetection,
  type Detection,
  noDetector,
  resolveSentenceLanguages,
  type SentenceDetector,
} from "./detect.ts";
export { fileLanguages } from "./file.ts";
export { type CatalogProject, chooseGrammar, type GrammarChoice } from "./grammar.ts";
export {
  type LanguageFile,
  type LanguageSettings,
  languageSourcesFor,
  projectDefaultLanguage,
} from "./host.ts";
export {
  type DocumentLanguage,
  documentLanguage,
  type LanguageShare,
  PRIMARY_SHARE,
} from "./primary.ts";
export {
  type LanguageSource,
  type LanguageSources,
  lookupFolderLanguages,
  type ResolvedLanguages,
  resolveSpanLanguages,
} from "./resolve.ts";
