import type { PanGlossEngine } from "./engine.ts";
import type { EntryCard, Query, Result, ScreenRow, SearchHit, WordAnalysis } from "./types.ts";

export interface FakeEngineData {
  analyses: Record<string, WordAnalysis>;
  entries: Record<string, EntryCard>;
  known: string[];
}

/** In-memory backend so views can be built before a real backend exists. */
export class FakeEngine implements PanGlossEngine {
  #loaded = false;
  readonly #data: FakeEngineData;

  constructor(data: FakeEngineData) {
    this.#data = data;
  }

  async loadProject(path: string): Promise<Result<void>> {
    if (path === "") return fail("bad_request", "empty project path");
    this.#loaded = true;
    return { ok: true, value: undefined };
  }

  async analyze(input: string): Promise<Result<WordAnalysis[]>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    const words = input.split(/\s+/).filter((w) => w !== "");
    return {
      ok: true,
      value: words.map((word) => this.#data.analyses[word] ?? { word, readings: [] }),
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
    const hits = Object.values(this.#data.analyses)
      .filter((a) => a.word.includes(query.text))
      .map((a) => ({ wordform: a.word, readings: a.readings }));
    return { ok: true, value: hits };
  }

  async entry(id: string): Promise<Result<EntryCard>> {
    const card = this.#data.entries[id];
    return card ? { ok: true, value: card } : fail("not_found", `no entry ${id}`);
  }

  async dispose(): Promise<void> {
    this.#loaded = false;
  }
}

function fail<T>(code: string, message: string): Result<T> {
  return { ok: false, error: { code, message } };
}
