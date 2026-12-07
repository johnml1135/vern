import type { EntryCard, Query, Result, ScreenRow, SearchHit, WordAnalysis } from "./types.ts";

/** The one interface every view uses. Backends: `pangloss serve` now, WASM later. */
export interface PanGlossEngine {
  /** Load a project. Backends only read it; they never write. */
  loadProject(path: string): Promise<Result<void>>;
  /** Analyze one word, or a text (split on whitespace). */
  analyze(input: string): Promise<Result<WordAnalysis[]>>;
  screen(words: string[]): Promise<Result<ScreenRow[]>>;
  search(query: Query): Promise<Result<SearchHit[]>>;
  entry(id: string): Promise<Result<EntryCard>>;
  dispose(): Promise<void>;
}
