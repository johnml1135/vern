export { type Acceptor, type ClassifyDeps, classifyOwnWords } from "./classify.ts";
export { type Extracted, extractFiles, type ReadError } from "./extract.ts";
export {
  buildWordReport,
  type MorphemeWord,
  PRIMARY_MIN_SHARE,
  primaryLanguage,
  type ReportInput,
  type ReportLanguage,
  type ReportMorpheme,
  type ReportOptions,
  type ReportWord,
} from "./report.ts";
export {
  type DictionaryRouting,
  type RoutedRead,
  type RoutedWord,
  routedWordAtOffset,
  routedWordsOfText,
  type WordRouting,
} from "./routed.ts";
export { type WordsOptions, wordAtOffset, wordsOfText } from "./text.ts";
export {
  type RawWord,
  type SourceFile,
  type VernacularFilter,
  vernacularFilter,
} from "./types.ts";
export {
  classifyWord,
  compileWordPattern,
  type FilteredWords,
  factsOfClass,
  filterUnknownWords,
  outsideScript,
  scriptsOfTags,
  type WordClass,
  type WordFacts,
  type WordPattern,
} from "./word-filter.ts";
export { wordsOfExtraction } from "./words.ts";
