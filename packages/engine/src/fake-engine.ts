import type { PanGlossEngine } from "./engine.ts";
import { fakeSegment } from "./fake-segment.ts";
import { fail } from "./internal/util.ts";
import { morphMatches } from "./search/query.ts";
import type {
  AnalyzeOptions,
  CheckOptions,
  CheckVerdict,
  EngineState,
  RequestOptions,
  Result,
  ScreenObject,
  ScreenResult,
  ScriptFix,
  SegmentRequest,
  SegmentResult,
  SuggestOptions,
  SuggestOutcome,
  WordAnalysis,
} from "./types.ts";

export interface FakeEngineData {
  analyses: Record<string, WordAnalysis>;
  known: string[];
  /** Corrections per misspelled word; absent means this fake lacks `suggest`. */
  suggestions?: Record<string, string[]>;
  /** Words PanGloss would call `wrong-script`, with their fix (#1051); absent means the fake never says so. */
  wrongScript?: Record<string, ScriptFix>;
  /** Make `ready` say the screen is unavailable (`no-screen`) or refused for this grammar (`refused`). */
  screen?: "no-screen" | "refused";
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
    this.#set({
      kind: "ready",
      project: path,
      loadMs: 0,
      capabilities: [
        "parse",
        "check",
        ...(this.#data.screen === "no-screen" ? [] : ["screen"]),
        ...(this.#data.suggestions ? ["suggest"] : []),
      ],
    });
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

  /** `maybe` when a recorded analysis of the word uses a queried object, `no` when it has analyses that do not, else `undecided`. */
  async screen(
    objects: ScreenObject[],
    words: string[],
    opts: RequestOptions = {},
  ): Promise<Result<ScreenResult>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    return {
      ok: true,
      value: {
        status:
          this.#data.screen === "refused"
            ? { state: "refused", code: "construct.phonology-rules", members: [] }
            : { state: "followed", members: [] },
        rows: words.map((wordform, index) => {
          const known = this.#data.analyses[wordform];
          if (!known) {
            return this.#data.known.includes(wordform)
              ? { index, wordform, answer: "undecided" as const, reason: "fake.no-analysis" }
              : { index, wordform, answer: "no" as const };
          }
          const uses = known.analyses.some((a) =>
            a.morphs.some((m) => objects.some((o) => morphMatches(m, o))),
          );
          return { index, wordform, answer: uses ? ("maybe" as const) : ("no" as const) };
        }),
      },
    };
  }

  async check(words: string[], opts: CheckOptions = {}): Promise<Result<CheckVerdict[]>> {
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    return {
      ok: true,
      value: words.map((w): CheckVerdict => {
        const fix = this.#data.wrongScript?.[w];
        if (fix) return { status: "wrong-script", fix };
        return { status: this.#data.known.includes(w) ? "accepted" : "misspelled" };
      }),
    };
  }

  /** The options of every `suggest` call, so a test can see what was sent. */
  readonly suggestCalls: SuggestOptions[] = [];

  async suggest(word: string, opts: SuggestOptions = {}): Promise<Result<SuggestOutcome>> {
    this.suggestCalls.push(opts);
    if (!this.#loaded) return fail("not_loaded", "no project loaded");
    if (opts.signal?.aborted) return fail("cancelled", "request cancelled");
    const table = this.#data.suggestions;
    if (!table) return fail("unsupported_op", "this fake has no suggest");
    if (this.#data.known.includes(word))
      return { ok: true, value: { status: "accepted", suggestions: [], complete: true } };
    const found = table[word] ?? [];
    return {
      ok: true,
      value: {
        status: found.length ? "suggestions" : "none",
        suggestions: found.map((w) => ({ word: w, kind: "edit" as const, edits: 1 })),
        complete: true,
      },
    };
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
