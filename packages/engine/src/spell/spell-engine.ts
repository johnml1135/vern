import type { CasePolicy } from "../config/types.ts";
import { type PanGlossEngine, supportsOp } from "../engine.ts";
import type { CostTable } from "../keyboard/types.ts";
import type { ClassSignature } from "../roots/types.ts";
import type {
  CheckVerdict,
  EngineError,
  RequestLane,
  Result,
  StemChoice,
  StemClassEntry,
  StemPreview,
  SuggestOutcome,
} from "../types.ts";
import { DICTIONARIES_CAPABILITY } from "./dictionaries.ts";

/**
 * What asking for the grammar's stem classes came to. `unavailable`: the loaded PanGloss's `--describe` does not say
 * `inventory` answers `stemClasses` (the old picker applies). `cannotAdd`: it does, and the answer has no
 * `stemClasses`: the grammar cannot hold added stems, which is not an empty list. `stopped`: a deadline, a cancel or
 * a work limit ended it before every class was listed.
 */
export type StemClassLookup =
  | { kind: "unavailable" }
  | { kind: "cannotAdd" }
  | { kind: "stopped" }
  | { kind: "ok"; classes: StemClassEntry[] }
  | { kind: "error"; error: EngineError };

/** What asking for corrections came to. `unavailable`: the loaded PanGloss has no `suggest` op. */
export type SuggestLookup =
  | { kind: "unavailable" }
  /** The ask was cancelled (a keystroke, a closed document): nothing is offered, nothing is logged. */
  | { kind: "stopped" }
  /** `slow`: asked for edit-1 only (see `SpellEngine.slow`). */
  | {
      kind: "ok";
      outcome: SuggestOutcome;
      slow: boolean;
      preparing?: true;
      /** A first answer: PanGloss is still looking and a final answer follows (#447). Never cached. */
      stillLooking?: true;
    }
  | { kind: "error"; error: EngineError };

/**
 * What asking for Added-stem choices came to. `unavailable`: the loaded PanGloss has no `stems` op (quiet: no
 * menu entries). `stopped`: the deadline or a cancel ended it, so nothing is offered and nothing is kept.
 */
export type StemLookup =
  | { kind: "unavailable" }
  | { kind: "stopped" }
  | { kind: "ok"; choices: StemChoice[] }
  | { kind: "error"; error: EngineError };

/** The slow label: asked edit-1 only up front, or PanGloss says the screen was not used or edits were capped at 1. */
const slowOf = (o: SuggestOutcome, asked: boolean): boolean =>
  asked || (o.screen !== undefined && o.screen !== "used") || o.maxEditsApplied === 1;

/**
 * PanGloss builds the screen once per session in the background (#1138), so the first `suggest` can answer
 * `screen: "unavailable"` with the edit-1 set while it builds. The answer carries no reason, and `unavailable` is
 * also permanent for a build without the screen and for a session holding supplied roots (serve-protocol.md, op
 * `suggest`), so vern decides from what it knows: with no `screen` capability or with roots it supplied, it is slow
 * mode (labelled and cached); otherwise it is "preparing" for at most `PREPARING_MAX_ASKS` uncached asks or
 * `PREPARING_MAX_MS` since the first, then slow mode (labelled and cached). A `used` answer resets the count.
 */
export const PREPARING_MAX_ASKS = 3;
export const PREPARING_MAX_MS = 20_000;

/** The preparing state of one grammar's cache: its asks so far and when the first was answered. */
interface PreparingState {
  asks: number;
  since: number;
}

/**
 * Verdicts and suggestions of one project. The grammar's identity (project, grammarId, configHash) empties the
 * cache when it changes; every entry's own key adds the case policy and the language set, so none is shared
 * across them: the key is (grammarId, configHash, casePolicy, languages, word).
 */
export class SpellCache {
  readonly #limit: number;
  #identity: string | undefined;
  readonly verdicts = new Map<string, CheckVerdict>();
  readonly suggestions = new Map<string, SuggestOutcome>();
  /** Answers of `screen: "unavailable"` seen for this grammar, without a built screen in between. */
  preparing: PreparingState | undefined;
  /**
   * The cost-table keys PanGloss refused, by table (`id@version`): left out of every later request, so a refusal is
   * asked once per session. Kept across grammar changes (a keyboard's keys do not change with the grammar).
   */
  readonly refusedKeys = new Map<string, Set<string>>();
  /** The tables whose dropped keys were already said on the output. */
  readonly refusalSaid = new Set<string>();

  constructor(limit = 20_000) {
    this.#limit = limit;
  }

  /** Drops everything when the grammar changed; undefined (an uncacheable build) means nothing is kept. */
  sync(identity: string | undefined): boolean {
    if (identity !== this.#identity) {
      this.verdicts.clear();
      this.suggestions.clear();
      this.preparing = undefined;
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

/** Added-stem choices the menu offers. */
export const STEM_CHOICES = 3;

/** serve takes at most this many checks in one `check` request. */
export const MAX_CHECKS = 65_536;
/**
 * Default checks per request. serve is one FIFO per project, so a large batch holds up hover and cursor
 * follow behind it; a small one lets them in between.
 */
export const DEFAULT_BATCH = 100;
/** Words per `check` in the background lane. */
export const BACKGROUND_BATCH = 25;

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
  /**
   * The keyboard cost table for a language (the first of the request's languages), or undefined. Sent with
   * `suggest` only when the server advertises `suggest.costTable`; part of the suggestion cache key.
   */
  costTable?: (language: string | undefined) => CostTable | undefined;
  /**
   * True when vern supplied roots to this session (the roots file holds entries): PanGloss then never uses its
   * screen, so `screen: "unavailable"` is permanent, not a build in progress.
   */
  suppliedRoots?: () => boolean;
  /** Test seam: milliseconds now. */
  now?: () => number;
  /** Where a dropped cost-table key is said, once per table and session. */
  log?: (line: string) => void;
}

/** What `suggest` answers for a key it refuses: `"costTable.sub.ஐ.ஔ" key "ஔ" must be one lowercase grapheme in NFC ...`. */
const REFUSED_KEY = /key "([^"]+)" must be one lowercase grapheme/u;

/**
 * The cost table without the given keys, in every place a key can stand (`sub` rows and columns, `ins`, `del`,
 * and the pairs of `trans`).
 */
export function withoutKeys(table: CostTable, keys: ReadonlySet<string>): CostTable {
  if (keys.size === 0) return table;
  const sub: CostTable["sub"] = {};
  for (const [a, row] of Object.entries(table.sub)) {
    if (keys.has(a)) continue;
    const kept = Object.fromEntries(Object.entries(row).filter(([b]) => !keys.has(b)));
    if (Object.keys(kept).length > 0) sub[a] = kept;
  }
  const only = (m: Record<string, number>) =>
    Object.fromEntries(Object.entries(m).filter(([k]) => !keys.has(k)));
  return {
    ...table,
    sub,
    ins: only(table.ins),
    del: only(table.del),
    trans: Object.fromEntries(
      Object.entries(table.trans).filter(([k]) => ![...keys].some((x) => k.includes(x))),
    ),
  };
}

/**
 * The keys PanGloss's current rule refuses that its refusal did not name: a key whose decomposition holds a
 * spacing mark (Mc, canonical class 0) after its first character, such as Tamil au U+0B94 (U+0B92 U+0BD7) or
 * U+0BCA (U+0BC6 U+0BBE). PanGloss's `is_mark` ignores such marks, so it counts the key as two graphemes
 * (sillsdev/PanGloss#1313). A lone U+0BC6 is accepted and stays. Delete this with the PanGloss fix.
 */
export function refusedByPanGloss(table: CostTable): Set<string> {
  const keys = new Set<string>();
  const add = (k: string) => {
    if (/.\p{Mc}/u.test(k.normalize("NFD"))) keys.add(k);
  };
  for (const [a, row] of Object.entries(table.sub)) {
    add(a);
    for (const b of Object.keys(row)) add(b);
  }
  for (const k of [...Object.keys(table.ins), ...Object.keys(table.del)]) add(k);
  return keys;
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
  readonly #costTable: ((language: string | undefined) => CostTable | undefined) | undefined;
  readonly #suppliedRoots: () => boolean;
  readonly #now: () => number;
  readonly #log: ((line: string) => void) | undefined;

  constructor(engine: PanGlossEngine, opts: SpellEngineOptions = {}) {
    this.#engine = engine;
    this.#cache = opts.cache ?? new SpellCache();
    this.#batch = Math.min(MAX_CHECKS, Math.max(1, Math.floor(opts.batchSize ?? DEFAULT_BATCH)));
    this.#max = opts.maxSuggestions ?? 10;
    this.#timeoutMs = opts.timeoutMs ?? 1000;
    this.#casePolicy = opts.casePolicy ?? "written-then-lower";
    this.#costTable = opts.costTable;
    this.#suppliedRoots = opts.suppliedRoots ?? (() => false);
    this.#now = opts.now ?? Date.now;
    this.#log = opts.log;
  }

  #identity(): string | undefined {
    const st = this.#engine.state;
    const g = st.kind === "ready" ? st.grammar : undefined;
    return g?.cacheable
      ? [st.kind === "ready" ? st.project : "", g.grammarId, g.configHash ?? ""].join("\0")
      : undefined;
  }

  /**
   * Slow mode known before asking: the loaded PanGloss has no `screen` capability, so `suggest` is capped at
   * edit-1. False while the engine is not ready. After a reply, `suggest` itself says (`screen`,
   * `maxEditsApplied`) and that wins; older PanGloss sends neither and stays silent.
   */
  get slow(): boolean {
    const st = this.#engine.state;
    return st.kind === "ready" && st.capabilities?.includes("screen") === false;
  }

  /**
   * The loaded PanGloss holds dictionary packs (its `ready` lists `dictionaries`, #914). False while the engine
   * is not ready: a dictionary language is then left unchecked, never sent to a PanGloss that may not know it.
   */
  get dictionariesAvailable(): boolean {
    return supportsOp(this.#engine, DICTIONARIES_CAPABILITY);
  }

  /** PanGloss's recommended first-answer and final times (`ready.suggestStaging`), when this build sends them. */
  #staging(): { firstAnswerMs: number; timeoutMs: number } | undefined {
    const st = this.#engine.state;
    return st.kind === "ready" ? st.suggestStaging : undefined;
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
    lane: RequestLane = "interactive",
  ): Promise<Result<Map<string, CheckVerdict>>> {
    const out = new Map<string, CheckVerdict>();
    this.#cache.sync(this.#identity());
    const todo: string[] = [];
    for (const w of new Set(words)) {
      const hit = this.#cache.verdicts.get(this.#key(w, languages));
      if (hit) out.set(w, hit);
      else todo.push(w);
    }
    // A background reader sends small batches: an interactive request waits behind at most one (#437).
    const batch = lane === "background" ? Math.min(this.#batch, BACKGROUND_BATCH) : this.#batch;
    for (let i = 0; i < todo.length; i += batch) {
      if (signal?.aborted)
        return { ok: false, error: { code: "cancelled", message: "spell check cancelled" } };
      const chunk = todo.slice(i, i + batch);
      const r = await this.#engine.check(chunk, {
        casePolicy: this.#casePolicy,
        lane,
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
    onPartial?: (partial: SuggestLookup) => void,
  ): Promise<SuggestLookup> {
    const keep = this.#cache.sync(this.#identity());
    const slow = this.slow;
    const table = this.#costTable?.(languages?.[0]);
    // Where PanGloss advertises staging, its own recommended times are used; the setting is for a PanGloss without them.
    const staging = this.#staging();
    const timeoutMs = staging?.timeoutMs ?? this.#timeoutMs;
    const key = `${this.#key(word, languages)}\0${this.#max}\0${timeoutMs}\0${slow ? 1 : 2}${table ? `\0${table.id}@${table.version}` : ""}`;
    const hit = this.#cache.suggestions.get(key);
    if (hit) return { kind: "ok", outcome: hit, slow: slowOf(hit, slow) };
    const tableId = table ? `${table.id}@${table.version}` : undefined;
    const refused = tableId ? this.#cache.refusedKeys.get(tableId) : undefined;
    let sent = table && refused ? withoutKeys(table, refused) : table;
    const stage = staging && onPartial ? { staging, onPartial, slow } : undefined;
    let r = await this.#suggestWith(word, languages, signal, slow, sent, timeoutMs, stage);
    // PanGloss refuses a cost-table key it does not accept and names it: leave out that key and ask again. A refusal
    // that names no key gets the keys its current rule refuses (sillsdev/PanGloss#1313) once. Never a key it accepts.
    for (
      let tries = 0;
      table && tableId && sent && !r.ok && r.error.code === "bad_request" && tries < 64;
      tries++
    ) {
      const named = REFUSED_KEY.exec(r.error.message)?.[1];
      const drop = named ? new Set([named]) : refusedByPanGloss(sent);
      const had = this.#cache.refusedKeys.get(tableId) ?? new Set<string>();
      const fresh = [...drop].filter((k) => !had.has(k));
      if (fresh.length === 0) break;
      for (const k of fresh) had.add(k);
      this.#cache.refusedKeys.set(tableId, had);
      sent = withoutKeys(table, had);
      r = await this.#suggestWith(word, languages, signal, slow, sent, timeoutMs, stage);
    }
    const dropped = tableId ? this.#cache.refusedKeys.get(tableId) : undefined;
    if (tableId && dropped && dropped.size > 0 && r.ok && !this.#cache.refusalSaid.has(tableId)) {
      this.#cache.refusalSaid.add(tableId);
      this.#log?.(
        `Vern spell: PanGloss refused cost-table keys of ${tableId}, left out for this session: ${[...dropped].join(" ")} (PanGloss#1313)`,
      );
    }
    if (!r.ok)
      return r.error.code === "unsupported_op"
        ? { kind: "unavailable" }
        : r.error.code === "cancelled"
          ? { kind: "stopped" }
          : { kind: "error", error: r.error };
    const preparing = this.#preparing(r.value, slow);
    if (keep && r.value.complete && !preparing) this.#cache.suggestions.set(key, r.value);
    return {
      kind: "ok",
      outcome: r.value,
      slow: preparing ? false : slowOf(r.value, slow),
      ...(preparing ? { preparing: true as const } : {}),
    };
  }

  #suggestWith(
    word: string,
    languages: readonly string[] | undefined,
    signal: AbortSignal | undefined,
    slow: boolean,
    table: CostTable | undefined,
    timeoutMs: number,
    stage?: {
      staging: { firstAnswerMs: number };
      onPartial: (partial: SuggestLookup) => void;
      slow: boolean;
    },
  ) {
    return this.#engine.suggest(word, {
      maxSuggestions: this.#max,
      timeoutMs,
      ...(stage
        ? {
            firstAnswerMs: stage.staging.firstAnswerMs,
            onPartial: (o: SuggestOutcome) =>
              stage.onPartial({
                kind: "ok",
                outcome: o,
                slow: slowOf(o, stage.slow),
                stillLooking: true,
              }),
          }
        : {}),
      ...(slow ? { maxEdits: 1 } : {}),
      ...(table ? { costTable: table } : {}),
      ...(languages?.length ? { languages: [...languages] } : {}),
      ...(signal ? { signal } : {}),
    });
  }

  /** Whether this answer is the screen still building: bounded, and never when `unavailable` is permanent. */
  #preparing(o: SuggestOutcome, askedSlow: boolean): boolean {
    if (o.screen !== "unavailable") {
      if (o.screen === "used") this.#cache.preparing = undefined;
      return false;
    }
    if (askedSlow || this.#suppliedRoots()) return false;
    const now = this.#now();
    const st = this.#cache.preparing ?? { asks: 0, since: now };
    this.#cache.preparing = st;
    st.asks++;
    return st.asks <= PREPARING_MAX_ASKS && now - st.since <= PREPARING_MAX_MS;
  }

  /**
   * Up to 3 ranked stems, each with its ranked classes, that make `word` parse (PanGloss `stems`), asked with `suggest` when the
   * menu opens and under the same deadline (`timeoutMs`). Nothing is cached: an answer depends on the session's
   * lexicon, which an accepted stem changes.
   */
  async stemChoices(word: string, signal?: AbortSignal): Promise<StemLookup> {
    const deadline = AbortSignal.timeout(this.#timeoutMs);
    const r = await this.#engine.stems([word], {
      limit: STEM_CHOICES,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!r.ok) {
      if (r.error.code === "unsupported_op") return { kind: "unavailable" };
      return r.error.code === "cancelled" ? { kind: "stopped" } : { kind: "error", error: r.error };
    }
    if (!r.value.complete) return { kind: "stopped" };
    return { kind: "ok", choices: r.value.results[0]?.choices ?? [] };
  }

  /** The grammar's stem classes (PanGloss `inventory`), asked under the same deadline as `stems`. Never cached. */
  async stemClasses(signal?: AbortSignal): Promise<StemClassLookup> {
    const deadline = AbortSignal.timeout(this.#timeoutMs);
    const r = await this.#engine.inventory({
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!r.ok) {
      if (r.error.code === "unsupported_op") return { kind: "unavailable" };
      return r.error.code === "cancelled" ? { kind: "stopped" } : { kind: "error", error: r.error };
    }
    if (!r.value.complete) return { kind: "stopped" };
    return r.value.stemClasses === undefined
      ? { kind: "cannotAdd" }
      : { kind: "ok", classes: r.value.stemClasses };
  }

  /** The "Other..." preview: does `word` parse with `stem` added in `cls`? `unsupported_op` where `stems` is absent. */
  stemPreview(
    word: string,
    stem: string,
    cls: ClassSignature,
    signal?: AbortSignal,
  ): Promise<Result<StemPreview>> {
    return this.#engine.stemPreview(word, stem, cls, signal ? { signal } : {});
  }
}
