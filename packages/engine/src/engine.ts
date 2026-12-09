import type {
  AnalyzeOptions,
  CheckOptions,
  CheckVerdict,
  EngineState,
  RequestOptions,
  Result,
  ScreenRow,
  SegmentRequest,
  SegmentResult,
  SuggestOptions,
  SuggestOutcome,
  WordAnalysis,
} from "./types.ts";

/** The one interface every view uses. Backends: `pangloss serve` now, WASM later. */
export interface PanGlossEngine {
  readonly state: EngineState;
  /** Called on every state change; returns an unsubscribe function. */
  onStateChange(listener: (state: EngineState) => void): () => void;
  /** Load a project. Backends only read it; they never write. Reloading replaces the old one. */
  loadProject(path: string): Promise<Result<void>>;
  /** Analyze one word. `full` (default) returns morphs; `light` returns status and signature. */
  analyze(word: string, opts?: AnalyzeOptions): Promise<Result<WordAnalysis>>;
  screen(words: string[]): Promise<Result<ScreenRow[]>>;
  /**
   * PanGloss's `segment` op: which characters form or join words, and the words of a text, judged by
   * the loaded project's writing systems. The answer type follows `request.mode`. An aborted
   * `opts.signal` cancels the request in PanGloss and returns the error code `cancelled`; a segmentation a
   * bound stopped (`work_limit`, `deadline`, ...) is an error with that code, never a partial list.
   */
  segment<R extends SegmentRequest>(
    request: R,
    opts?: RequestOptions,
  ): Promise<Result<SegmentResult<R>>>;
  /**
   * One spelling verdict per word, in order (PanGloss `check`). A server whose `ready` does not list `check`
   * answers the error code `unsupported_op` (there is no parse-based substitute); callers gate on
   * `supportsOp(engine, "check")`. An aborted `opts.signal` returns the error code `cancelled`.
   */
  check(words: string[], opts?: CheckOptions): Promise<Result<CheckVerdict[]>>;
  /**
   * Corrections for one word (PanGloss `suggest`). A server whose `ready` does not list `suggest` answers the
   * error code `unsupported_op`; callers gate on `supportsOp(engine, "suggest")` first.
   */
  suggest(word: string, opts?: SuggestOptions): Promise<Result<SuggestOutcome>>;
  dispose(): Promise<void>;
}

/** Whether the engine's loaded server lists `op` in its `ready` capabilities. False until ready. */
export function supportsOp(engine: Pick<PanGlossEngine, "state">, op: string): boolean {
  const st = engine.state;
  return st.kind === "ready" && (st.capabilities?.includes(op) ?? false);
}
