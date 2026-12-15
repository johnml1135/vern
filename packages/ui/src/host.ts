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
export { piecesOf } from "./multistr.ts";
export type {
  Api,
  EntryChoice,
  GuidePreview,
  GuideQueriesReply,
  GuideQueryHit,
  GuideQueryOutcome,
  GuideQueryResult,
  GuideReference,
  GuideRunResult,
  HostPush,
  Method,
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
export { createRpcServer, type Handlers } from "./rpc.ts";
export { type StatusView, statusView } from "./status.ts";
