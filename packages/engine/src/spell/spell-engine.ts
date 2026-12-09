import type { CasePolicy } from "../config/types.ts";
import type { PanGlossEngine } from "../engine.ts";
import { screenCannotAnswer } from "../screen.ts";
import type { CheckVerdict, EngineError, Result, SuggestOutcome } from "../types.ts";

/** What asking for corrections came to. `unavailable`: the loaded PanGloss has no `suggest` op. */
export type SuggestLookup =
  | { kind: "unavailable" }
  /** `slow`: asked for edit-1 only (see `SpellEngine.slow`). */
  | { kind: "ok"; outcome: SuggestOutcome; slow: boolean }
  | { kind: "error"; error: EngineError };

/**
 * Verdicts and suggestions of one project. The grammar's identity (project, grammarId, configHash) empties the
 * cache when it changes; every entry's own key adds the case policy and the language set, so none is shared
 * across them: the key is (grammarId, configHash, casePolicy, languages, word).
 */
export class SpellCache {
  readonly #limit: number;
  #identity: string | undefined;
  /** Whether the screen cannot answer for this grammar, learned once by a probe and kept per identity. */
  screenCannotAnswer: boolean | undefined;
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
      this.screenCannotAnswer = undefined;
      this.#identity = identity;
    }
    return identity !== undefined;
  }

  setVerdict(key: string, v: CheckVerdict): void {
    if (this.verdicts.size >= this.#limit)
      this.verdicts.delete(this.verdicts.keys().next().value as string);
    this.verdicts.set(key, v);
  }
}

/** serve takes at most this many checks in one `check` request. */
export const MAX_CHECKS = 65_536;
/**
 * Default checks per request. serve is one FIFO per project, so a large batch holds up hover and cursor
 * follow behind it; a small one lets them in between.
 */
export const DEFAULT_BATCH = 100;

export interface SpellEngineOptions {
  cache?: SpellCache;
  /** Words per `check` request, clamped to 1..65,536; default 100. */
  batchSize?: number;
  /** Suggestions asked per word; default 10. */
  maxSuggestions?: number;
  /** Wall clock `suggest` may take in total; default 1000 ms. */
  timeoutMs?: number;
  /** Default `written-then-lower`. Part of the cache key. */
  casePolicy?: CasePolicy;
}

/**
 * Spelling on a resident PanGloss engine. Verdicts come from `check` (distinct words, in batches, cancellable
 * by a signal); suggestions come from `suggest`, one word at a time and only when asked.
 * Only finished verdicts (`accepted`, `misspelled`, `wrong-script`) are cached: an `incomplete` one is asked again.
 * There is no gate on the engine's `state`: a pooled engine is idle until a request loads it, so "this PanGloss
 * lacks the op" is decided only by a loaded server's `unsupported_op` answer.
 */
export class SpellEngine {
  readonly #engine: PanGlossEngine;
  readonly #cache: SpellCache;
  readonly #batch: number;
  readonly #max: number;
  readonly #timeoutMs: number;
  readonly #casePolicy: CasePolicy;

  constructor(engine: PanGlossEngine, opts: SpellEngineOptions = {}) {
    this.#engine = engine;
    this.#cache = opts.cache ?? new SpellCache();
    this.#batch = Math.min(MAX_CHECKS, Math.max(1, Math.floor(opts.batchSize ?? DEFAULT_BATCH)));
    this.#max = opts.maxSuggestions ?? 10;
    this.#timeoutMs = opts.timeoutMs ?? 1000;
    this.#casePolicy = opts.casePolicy ?? "written-then-lower";
  }

  #identity(): string | undefined {
    const st = this.#engine.state;
    const g = st.kind === "ready" ? st.grammar : undefined;
    return g?.cacheable
      ? [st.kind === "ready" ? st.project : "", g.grammarId, g.configHash ?? ""].join("\0")
      : undefined;
  }

  /**
   * Slow mode: the screen cannot prefilter this grammar, so `suggest` is asked for edit-1 only. True when the
   * loaded PanGloss has no `screen`, or when one probe screen is refused for a reason other than a bad id
   * (`screenCannotAnswer`, the same reading search uses); the probe's answer is kept per grammar identity.
   * False while the engine is not ready or the probe fails (nothing is known, nothing is kept).
   */
  async isSlow(signal?: AbortSignal): Promise<boolean> {
    const st = this.#engine.state;
    if (st.kind !== "ready") return false;
    if (st.capabilities?.includes("screen") === false) return true;
    const keep = this.#cache.sync(this.#identity());
    if (this.#cache.screenCannotAnswer !== undefined) return this.#cache.screenCannotAnswer;
    const r = await this.#engine.screen(
      [{ kind: "root", id: "00000000-0000-0000-0000-000000000000" }],
      ["a"],
      signal ? { signal } : {},
    );
    if (!r.ok) return false;
    const cannot = screenCannotAnswer(r.value.status);
    if (keep) this.#cache.screenCannotAnswer = cannot;
    return cannot;
  }

  #key(word: string, languages: readonly string[] | undefined): string {
    return [this.#casePolicy, (languages ?? []).join(","), word].join("\0");
  }

  /**
   * One verdict per distinct word, in `languages` (absent: the session language). A cancelled run is the error
   * `cancelled`; a server without `check` is `unsupported_op`.
   */
  async verdicts(
    words: Iterable<string>,
    signal?: AbortSignal,
    languages?: readonly string[],
  ): Promise<Result<Map<string, CheckVerdict>>> {
    const out = new Map<string, CheckVerdict>();
    this.#cache.sync(this.#identity());
    const todo: string[] = [];
    for (const w of new Set(words)) {
      const hit = this.#cache.verdicts.get(this.#key(w, languages));
      if (hit) out.set(w, hit);
      else todo.push(w);
    }
    for (let i = 0; i < todo.length; i += this.#batch) {
      if (signal?.aborted)
        return { ok: false, error: { code: "cancelled", message: "spell check cancelled" } };
      const chunk = todo.slice(i, i + this.#batch);
      const r = await this.#engine.check(chunk, {
        casePolicy: this.#casePolicy,
        ...(languages?.length ? { languages: [...languages] } : {}),
        ...(signal ? { signal } : {}),
      });
      if (!r.ok) return r;
      // The identity is read after the reply: a reload during the request must not poison the new cache.
      const keep = this.#cache.sync(this.#identity());
      chunk.forEach((w, j) => {
        const v = r.value[j];
        if (!v) return;
        out.set(w, v);
        if (
          keep &&
          (v.status === "accepted" || v.status === "misspelled" || v.status === "wrong-script")
        )
          this.#cache.setVerdict(this.#key(w, languages), v);
      });
    }
    return { ok: true, value: out };
  }

  async suggestions(
    word: string,
    signal?: AbortSignal,
    languages?: readonly string[],
  ): Promise<SuggestLookup> {
    const keep = this.#cache.sync(this.#identity());
    const slow = await this.isSlow(signal);
    const key = `${this.#key(word, languages)}\0${this.#max}\0${this.#timeoutMs}\0${slow ? 1 : 2}`;
    const hit = this.#cache.suggestions.get(key);
    if (hit) return { kind: "ok", outcome: hit, slow };
    const r = await this.#engine.suggest(word, {
      maxSuggestions: this.#max,
      timeoutMs: this.#timeoutMs,
      ...(slow ? { maxEdits: 1 } : {}),
      ...(languages?.length ? { languages: [...languages] } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!r.ok)
      return r.error.code === "unsupported_op"
        ? { kind: "unavailable" }
        : { kind: "error", error: r.error };
    if (keep && r.value.complete) this.#cache.suggestions.set(key, r.value);
    return { kind: "ok", outcome: r.value, slow };
  }
}
