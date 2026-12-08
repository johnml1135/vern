import type { PanGlossEngine } from "./engine.ts";
import type {
  AnalyzeOptions,
  EngineState,
  EntryCard,
  Result,
  ScreenRow,
  SegmentRequest,
  SegmentResult,
  SegmentWord,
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

  async entry(id: string): Promise<Result<EntryCard>> {
    const card = this.#data.entries[id];
    return card ? { ok: true, value: card } : fail("not_found", `no entry ${id}`);
  }

  /** PanGloss's `segment` with the Unicode set alone (no writing-system profile) and no `offsetMap`. */
  async segment<R extends SegmentRequest>(request: R): Promise<Result<SegmentResult<R>>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    const req: SegmentRequest = request;
    if (req.mode !== "words") {
      const test = req.mode === "isWordForming" ? isWordForming : (c: string) => JOINERS.has(c);
      return ok({ results: req.chars.map(test) });
    }
    if (req.offsetMap) return fail("not_implemented", "the fake engine has no offsetMap");
    const words: SegmentWord[] = [];
    for (const { start, end } of req.spans ?? [{ start: 0, end: req.text.length }]) {
      for (const m of req.text.slice(start, end).matchAll(WORD)) {
        words.push({ start: start + m.index, end: start + m.index + m[0].length, text: m[0] });
      }
    }
    return ok({ words });
  }

  async dispose(): Promise<void> {
    this.#loaded = false;
    this.#set({ kind: "idle" });
  }
}

// The joiners of serve-protocol.md ("Op segment"): they stay in a word only between two word-forming characters.
const JOINERS = new Set(["'", "\u2019", "\u200d", "\u200c"]);
const isWordForming = (c: string): boolean => /^[\p{L}\p{M}\p{N}]$/u.test(c) && c !== "\u200b";
const WORD = /[\p{L}\p{M}\p{N}]+(?:(?:['\u2019]|\u200d|\u200c)[\p{L}\p{M}\p{N}]+)*/gu;

// The caller's `R` names the shape of `request.mode`, which `segment` returns.
const ok = <R extends SegmentRequest>(value: unknown): Result<SegmentResult<R>> => ({
  ok: true,
  value: value as SegmentResult<R>,
});

function fail<T>(code: string, message: string): Result<T> {
  return { ok: false, error: { code, message } };
}
