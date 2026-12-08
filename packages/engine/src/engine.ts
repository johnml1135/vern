import type {
  AnalyzeOptions,
  EngineState,
  EntryCard,
  Result,
  ScreenRow,
  SegmentRequest,
  SegmentResult,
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
  entry(id: string): Promise<Result<EntryCard>>;
  /**
   * PanGloss's `segment` op: which characters form or join words, and the words of a text, judged by
   * the loaded project's writing systems. The answer type follows `request.mode`.
   */
  segment<R extends SegmentRequest>(request: R): Promise<Result<SegmentResult<R>>>;
  dispose(): Promise<void>;
}
