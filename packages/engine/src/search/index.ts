export { isSearchable, SEARCHABLE_EXTENSIONS } from "@vern/extract";
export {
  collectFiles,
  DEFAULT_FILE_LIMITS,
  type FileCandidate,
  type FileLimits,
  type FileOmissions,
  folderNeedsRescan,
  noOmissions,
  patchExceedsLimits,
  scanIsLimited,
} from "./files.ts";
export {
  type FindOptions,
  type FoundWordforms,
  findWordforms,
  findWordformsIn,
  type Occurrence,
  routeSpans,
  type SpanRouting,
  type WordformOccurrences,
} from "./occurrences.ts";
export { compileQuery, morphMatches } from "./query.ts";
export {
  type Lexicon,
  type MsaMatch,
  type MsaRestriction,
  parseQueryText,
  type ResolvedToken,
  resolveQuery,
} from "./resolve.ts";
export { queryOfRunLine } from "./run-line.ts";
export {
  DEFAULT_MAX_CONFIRM,
  type SearchCounts,
  type SearchDeps,
  type SearchOptions,
  type SearchOutcome,
  searchMorphemes,
} from "./search.ts";
export {
  DEFAULT_MAX_WORDFORMS,
  type RoutedSearchDeps,
  type RoutedSearchOptions,
  type SearchLimits,
  searchWorkspace,
  searchWorkspaceRouted,
  type WorkspaceDeps,
  type WorkspaceHit,
  type WorkspaceOutcome,
  type WorkspaceSearchOptions,
} from "./workspace.ts";
export {
  DEFAULT_SEARCH_LIMITS,
  STREAM_BATCH,
  STREAM_MAX_OCCURRENCES,
  type StreamOptions,
  type StreamProgress,
  searchWorkspaceStream,
  searchWorkspaceStreamRouted,
} from "./workspace-stream.ts";
export {
  patchWorkspaceWords,
  type WordformGroup,
  type WorkspaceWords,
  type WorkspaceWordsOptions,
  workspaceWordforms,
} from "./workspace-words.ts";
