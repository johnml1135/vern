export {
  applyDetection,
  type Detection,
  noDetector,
  resolveSentenceLanguages,
  type SentenceDetector,
} from "./detect.ts";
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
