// The React-free part of ui, safe to import from an extension host.

export {
  type GlossTiers,
  glossTiersOf,
  type Headwords,
  headwordsOf,
  type InterlinearCell,
  type InterlinearModel,
  type InterlinearRow,
  interlinearModels,
  interlinearOf,
  NULL_MARK,
  plainMorph,
  type RowKey,
} from "./interlinear.ts";
export {
  applyGlossesPayload,
  buildInterlinearLines,
  type GlossBufferState,
  type GlossDisplayToken,
  type InterlinearLine,
  type LineToken,
  type RawToken,
  type RawTokenKind,
  splitGlossTokens,
  tokenizeRawSegment,
  wordKey,
  wordStateFromAnalysis,
} from "./interlinear-doc.ts";
export { piecesOf } from "./multistr.ts";
export type {
  AddedStem,
  Api,
  BuildWordMorpheme,
  BuildWordState,
  EntryChoice,
  HostPush,
  InterlinearDocPayload,
  InterlinearGlossesPayload,
  InterlinearMode,
  InterlinearReading,
  InterlinearSpan,
  InterlinearStatusPayload,
  InterlinearWordState,
  Method,
  MorphemeSearchParams,
  MorphemeSearchReply,
  PanelState,
  RootAcceptFailure,
  RootAcceptItem,
  RootFinderState,
  RootRowState,
  RootWordState,
  RpcRequest,
  RpcResponse,
  SearchProgress,
  SearchState,
  SelectionItem,
  SelectionProject,
  SelectionState,
} from "./protocol.ts";
export { ENTRY_CHOICE_LIMIT } from "./protocol.ts";
export { splitQuery } from "./query.ts";
export { createRpcServer, type Handlers } from "./rpc.ts";
export { type StatusView, signNoun, statusView } from "./status.ts";
