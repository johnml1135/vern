export { isSearchable, SEARCHABLE_EXTENSIONS } from "@vern/extract";
export { CliQueryScreen, type CliQueryScreenOptions } from "./cli-screen.ts";
export {
  collectFiles,
  DEFAULT_FILE_LIMITS,
  type FileCandidate,
  type FileLimits,
  type FileOmissions,
  noOmissions,
} from "./files.ts";
export {
  type Extracted,
  extractFiles,
  type FindOptions,
  type FoundWordforms,
  findWordforms,
  findWordformsIn,
  type Occurrence,
  type ReadError,
  routeSpans,
  type SourceFile,
  type SpanRouting,
  type VernacularFilter,
  vernacularFilter,
  type WordformOccurrences,
  type WordsOptions,
  wordAtOffset,
  wordsOfText,
} from "./occurrences.ts";
export { normalizePath, samePath } from "./path.ts";
export { compileQuery, morphMatches, type ScreenObject } from "./query.ts";
export {
  type Lexicon,
  type MsaMatch,
  type MsaRestriction,
  parseQueryText,
  type ResolvedToken,
  resolveQuery,
} from "./resolve.ts";
export type {
  QueryAnswer,
  QueryMemberStatus,
  QueryScreen,
  QueryScreenOptions,
  QueryScreenResult,
  QueryScreenRow,
  QueryStatus,
} from "./screen.ts";
export {
  DEFAULT_MAX_CONFIRM,
  type SearchCounts,
  type SearchDeps,
  type SearchOptions,
  type SearchOutcome,
  searchMorphemes,
} from "./search.ts";
export type { RawWord } from "./words.ts";
export {
  DEFAULT_MAX_WORDFORMS,
  type RoutedSearchDeps,
  type RoutedSearchOptions,
  searchWorkspace,
  searchWorkspaceRouted,
  type WorkspaceDeps,
  type WorkspaceHit,
  type WorkspaceOutcome,
  type WorkspaceSearchOptions,
} from "./workspace.ts";
