export { isSearchable, SEARCHABLE_EXTENSIONS } from "@vern/extract";
export { coverageComplete, coverageText, scanCoverage } from "./coverage.ts";
export {
  EXPORT_COLUMNS,
  type ExportFormat,
  exportNote,
  exportRow,
  exportSearch,
  morphLine,
} from "./export.ts";
export {
  collectFiles,
  DEFAULT_FILE_LIMITS,
  type FileCandidate,
  type FileLimits,
  type FileOmissions,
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
  resolveQueryWithSupplied,
  type SuppliedRootLookup,
} from "./resolve.ts";
export {
  addedStemIds,
  type Confirmed,
  type ConfirmOptions,
  confirmWord,
  type Screened,
  type SearchCounts,
  type SearchDeps,
  screenMorphemes,
  traceWord,
} from "./search.ts";
export { needsTrace, traceHits } from "./trace.ts";
export {
  type ConfirmOutcome,
  type CoverageShare,
  DEFAULT_MAX_WORDFORMS,
  type ProjectSearchTotals,
  type RoutedSearchDeps,
  type SearchCoverage,
  type SearchLimits,
  type WorkspaceDeps,
  type WorkspaceHit,
  type WorkspaceOutcome,
  withoutProjects,
} from "./workspace.ts";
export {
  DEFAULT_SEARCH_LIMITS,
  filesAsCandidates,
  STREAM_BATCH,
  STREAM_MAX_OCCURRENCES,
  type StreamControl,
  type StreamOptions,
  type StreamProgress,
  searchFiles,
  searchFilesRouted,
  searchMostFrequent,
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
