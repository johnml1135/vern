import type { CasePolicy } from "../config/types.ts";
import { type PanGlossEngine, supportsOp } from "../engine.ts";
import type { CheckVerdict, EngineError, Result, SuggestOutcome } from "../types.ts";

/** What asking for corrections came to. `unavailable`: the PanGloss behind the engine has no `suggest` op. */
export type SuggestLookup =
  | { kind: "unavailable" }
  | { kind: "ok"; outcome: SuggestOutcome }
  | { kind: "error"; error: EngineError };

/** Verdicts and suggestions of one project, kept while its grammar identity is unchanged. */
export class SpellCache {
  readonly #limit: number;
  #identity: string | undefined;
  readonly verdicts = new Map<string, CheckVerdict>();
  readonly suggestions = new Map<string, SuggestOutcome>();

  constructor(limit = 20_000) {
    this.#limit = limit;
  }

  /** Drops everything when the grammar changed; undefined (an uncacheable build) means nothing is kept. */
  sync(identity: string | undefined): boolean {
    if (identity !== this.#identity) {
      this.verdicts.clear();
      this.suggestions.clear();
      this.#identity = identity;
    }
    return identity !== undefined;
  }

  setVerdict(word: string, v: CheckVerdict): void {
    if (this.verdicts.size >= this.#limit)
      this.verdicts.delete(this.verdicts.keys().next().value as string);
    this.verdicts.set(word, v);
  }
}

export interface SpellEngineOptions {
  cache?: SpellCache;
  /** Words per `check` request; default 500 (serve takes up to 65,536). */
  batchSize?: number;
  maxSuggestions?: number;
  /** Default `written-then-lower`. Part of the cache key. */
  casePolicy?: CasePolicy;
  /** Ordered languages asked of `check`; absent means the session language. Part of the cache key. */
  languages?: readonly string[];
}

/**
 * Spelling on a resident PanGloss engine. Verdicts come from `check` (distinct words, in batches, cancellable
 * by a signal); suggestions come from `suggest`, one word at a time and only when asked.
 * Only finished verdicts (`accepted`, `misspelled`) are cached: an `incomplete` one is asked again.
 */
export class SpellEngine {
  readonly #engine: PanGlossEngine;
  readonly #cache: SpellCache;
  readonly #batch: number;
  readonly #max: number;
  readonly #casePolicy: CasePolicy;
  readonly #languages: readonly string[] | undefined;

  constructor(engine: PanGlossEngine, opts: SpellEngineOptions = {}) {
    this.#engine = engine;
    this.#cache = opts.cache ?? new SpellCache();
    this.#batch = opts.batchSize ?? 500;
    this.#max = opts.maxSuggestions ?? 8;
    this.#casePolicy = opts.casePolicy ?? "written-then-lower";
    this.#languages = opts.languages;
  }

  /** True when the server lists `check`. Without it spell checking is off for this project. */
  get checkAvailable(): boolean {
    return supportsOp(this.#engine, "check");
  }

  /** True when the server lists `suggest`. Known only after the project loaded. */
  get suggestAvailable(): boolean {
    return supportsOp(this.#engine, "suggest");
  }

  #identity(): string | undefined {
    const st = this.#engine.state;
    const g = st.kind === "ready" ? st.grammar : undefined;
    return g?.cacheable
      ? `${st.kind === "ready" ? st.project : ""}\0${g.grammarId}\0${g.configHash ?? ""}`
      : undefined;
  }

  /** One verdict per distinct word. A cancelled run is the error `cancelled`. */
  async verdicts(
    words: Iterable<string>,
    signal?: AbortSignal,
  ): Promise<Result<Map<string, CheckVerdict>>> {
    const out = new Map<string, CheckVerdict>();
    this.#cache.sync(this.#identity());
    const todo: string[] = [];
    for (const w of new Set(words)) {
      const hit = this.#cache.verdicts.get(w);
      if (hit) out.set(w, hit);
      else todo.push(w);
    }
    for (let i = 0; i < todo.length; i += this.#batch) {
      if (signal?.aborted)
        return { ok: false, error: { code: "cancelled", message: "spell check cancelled" } };
      const chunk = todo.slice(i, i + this.#batch);
      const r = await this.#engine.check(chunk, {
        casePolicy: this.#casePolicy,
        ...(this.#languages ? { languages: [...this.#languages] } : {}),
        ...(signal ? { signal } : {}),
      });
      if (!r.ok) return r;
      // The identity is read after the reply: a reload during the request must not poison the new cache.
      const keep = this.#cache.sync(this.#identity());
      chunk.forEach((w, j) => {
        const v = r.value[j];
        if (!v) return;
        out.set(w, v);
        if (keep && (v.status === "accepted" || v.status === "misspelled"))
          this.#cache.setVerdict(w, v);
      });
    }
    return { ok: true, value: out };
  }

  async suggestions(word: string, signal?: AbortSignal): Promise<SuggestLookup> {
    if (!this.suggestAvailable) return { kind: "unavailable" };
    const keep = this.#cache.sync(this.#identity());
    const hit = this.#cache.suggestions.get(word);
    if (hit) return { kind: "ok", outcome: hit };
    const r = await this.#engine.suggest(word, {
      maxSuggestions: this.#max,
      ...(signal ? { signal } : {}),
    });
    if (!r.ok)
      return r.error.code === "unsupported_op"
        ? { kind: "unavailable" }
        : { kind: "error", error: r.error };
    if (keep && r.value.complete) this.#cache.suggestions.set(word, r.value);
    return { kind: "ok", outcome: r.value };
  }
}
