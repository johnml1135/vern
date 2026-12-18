export { type Acceptor, type ClassifyDeps, classifyOwnWords } from "./classify.ts";
export { type Extracted, extractFiles, type ReadError } from "./extract.ts";
export {
  buildWordCountsTsv,
  buildWordReport,
  type MorphemeWord,
  primaryLanguage,
  type ReportInput,
  type ReportLanguage,
  type ReportMorpheme,
  type ReportOptions,
  type ReportProvenance,
  type ReportWord,
} from "./report.ts";
export {
  type DictionaryRouting,
  extractSource,
  type RoutedRead,
  type RoutedWord,
  routedWordInExtraction,
  routedWordsInExtraction,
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
  hasLetter,
  outsideScript,
  passesPrescreen,
  prescreen,
  scriptClass,
  scriptsOfTags,
  unicodeScriptNames,
  type WordClass,
  type WordFacts,
  type WordPattern,
} from "./word-filter.ts";
export { wordsOfExtraction } from "./words.ts";
