export { privateLanguage } from "../internal/util.ts";
export {
  type AcceptedCount,
  acceptedBreakdown,
  BreakdownTally,
  type LanguageBreakdown,
  type LanguageShare,
  type LensSource,
  type LensSpan,
  languageBreakdown,
  lensSpans,
  PRIMARY_MIN_SHARE,
  sourceLabel,
  wordCharacters,
} from "./breakdown.ts";
export {
  applyDetection,
  type Detection,
  noDetector,
  resolveSentenceLanguages,
  type SentenceDetector,
} from "./detect.ts";
export { fileLanguages, frontMatterFonts } from "./file.ts";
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
