import type { PanGlossEngine } from "./engine.ts";
import { fakeSegment } from "./fake-segment.ts";
import type {
  AnalyzeOptions,
  EngineState,
  EntryCard,
  RequestOptions,
  Result,
  ScreenRow,
  SegmentRequest,
  SegmentResult,
  WordAnalysis,
} from "./types.ts";

export interface FakeEngineData {
  analyses: Record<string, WordAnalysis>;
  entries: Record<string, EntryCard>;
  known: string[];
}

/** In-memory backend so views can be built before a real backend exists. */
export class FakeEngine implements PanGlossEngine {
  #loaded = false;
  #state: EngineState = { kind: "idle" };
  readonly #listeners = new Set<(s: EngineState) => void>();
  readonly #data: FakeEngineData;

  constructor(data: FakeEngineData) {
    this.#data = data;
  }

  get state(): EngineState {
    return this.#state;
  }

  onStateChange(listener: (state: EngineState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #set(state: EngineState): void {
    this.#state = state;
    for (const l of this.#listeners) l(state);
  }

  async loadProject(path: string): Promise<Result<void>> {
    if (path === "") return fail("bad_request", "empty project path");
    this.#loaded = true;
    this.#set({ kind: "ready", project: path, loadMs: 0 });
    return { ok: true, value: undefined };
  }

  async analyze(word: string, opts: AnalyzeOptions = {}): Promise<Result<WordAnalysis>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    const known = this.#data.analyses[word];
    return {
      ok: true,
      value: known ?? {
        word,
        detail: opts.detail ?? "full",
        status: "no-parse",
        analyses: [],
        capped: false,
        guessed: false,
        workSteps: 0,
        elapsedMs: 0,
      },
    };
  }

  async screen(words: string[]): Promise<Result<ScreenRow[]>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    return {
      ok: true,
      value: words.map((wordform, index): ScreenRow => {
        const known = this.#data.known.includes(wordform);
        return known ? { index, wordform, outcome: "yes" } : { index, wordform, outcome: "no" };
      }),
    };
  }

  async entry(id: string): Promise<Result<EntryCard>> {
    const card = this.#data.entries[id];
    return card ? { ok: true, value: card } : fail("not_found", `no entry ${id}`);
  }

  async segment<R extends SegmentRequest>(
    request: R,
    opts: RequestOptions = {},
  ): Promise<Result<SegmentResult<R>>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    const r = fakeSegment(request);
    // The caller's `R` names the shape of `request.mode`, which `fakeSegment` returns.
    return r as Result<SegmentResult<R>>;
  }

  async dispose(): Promise<void> {
    this.#loaded = false;
    this.#set({ kind: "idle" });
  }
}

function fail<T>(code: string, message: string): Result<T> {
  return { ok: false, error: { code, message } };
}
