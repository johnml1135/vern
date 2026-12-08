import type { PanGlossEngine } from "./engine.ts";
import { compileQuery, matchingAnalyses } from "./search/query.ts";
import type {
  AnalyzeOptions,
  EngineState,
  EntryCard,
  Query,
  Result,
  ScreenRow,
  SearchHit,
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

  async search(query: Query): Promise<Result<SearchHit[]>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    const compiled = compileQuery(query);
    if (!compiled.ok) return compiled;
    const hits: SearchHit[] = [];
    for (const a of Object.values(this.#data.analyses)) {
      const used = matchingAnalyses(a.analyses, compiled.value);
      if (used.length > 0) hits.push({ wordform: a.word, answer: "confirmed", analyses: used });
    }
    return { ok: true, value: hits };
  }

  async entry(id: string): Promise<Result<EntryCard>> {
    const card = this.#data.entries[id];
    return card ? { ok: true, value: card } : fail("not_found", `no entry ${id}`);
  }

  async dispose(): Promise<void> {
    this.#loaded = false;
    this.#set({ kind: "idle" });
  }
}

function fail<T>(code: string, message: string): Result<T> {
  return { ok: false, error: { code, message } };
}
