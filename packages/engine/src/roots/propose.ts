import type { PanGlossEngine } from "../engine.ts";
import { type Result, STEMS_MAX_WORDS, type StemCandidate, type WordStems } from "../types.ts";
import { mergeStemCandidates } from "./candidates.ts";

/** Words per `stems` request: the PanGloss lead's 25 to 50, so the first rows show fast and a cancel lands between chunks. */
export const STEMS_CHUNK = 40;

/** Stems per word the Root finder asks for: the first few are shown and the person expands (PanGloss stops early once none can be outranked). */
export const STEMS_LIMIT = 5;

/** The whole-batch `timeoutMs` for a chunk of that size: about 10 s, PanGloss's most. */
export const STEMS_TIMEOUT_MS = 10_000;

export interface ProposeOptions {
  /** Words per request, 1 to `STEMS_MAX_WORDS`. Default `STEMS_CHUNK`. */
  chunk?: number;
  /** Stems per word; the Root finder asks `STEMS_LIMIT`. */
  limit?: number;
  /** Token counts per input word forwarded to PanGloss `stems({ groupByStem: true, wordCounts })`. */
  wordCounts?: Readonly<Record<string, number>>;
  /** `timeoutMs` for each request: a chunk of 25 to 50 words needs about 10 s (PanGloss's default is 1 s). */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Called with each request's decided words, how many words are handled so far, and the grouped candidates so far. */
  onChunk?: (results: WordStems[], handled: number, candidates: StemCandidate[]) => void;
}

export interface ProposeOutcome {
  /** The words answered, in input order; a word whose own search was cut short with nothing found is not here. */
  results: WordStems[];
  /** Cross-word grouped candidates from PanGloss `stems({ groupByStem: true, wordCounts })` (merged across chunks). */
  candidates: StemCandidate[];
  /** Words whose search ran out with no choice found: no proposal, never a "no root". */
  undecided: string[];
  /** Words whose grammar has no lexical pattern entry to guess a root from (`status: unavailable`). */
  unavailable: number;
  /** The first stop reason seen (`deadline`, ...). */
  stopReason?: string;
  /** The run was cancelled; `results` and `candidates` are what finished before. */
  cancelled: boolean;
}

function sliceCounts(
  slice: readonly string[],
  counts: Readonly<Record<string, number>> | undefined,
): Record<string, number> | undefined {
  if (!counts) return undefined;
  const out = Object.create(null) as Record<string, number>;
  for (const w of slice) {
    if (Object.hasOwn(counts, w)) out[w] = counts[w] as number;
  }
  return out;
}

/**
 * Asks `stems` for every word in chunks with `groupByStem: true` (and `wordCounts` when provided). A stopped request
 * returns its finished prefix, and the run resumes at `results.length` (a deadline always reports at least the first
 * word, so that makes progress). A word cut short with no choice found is `undecided` and the run goes on past it.
 * An engine error ends the run as that error (no partial list is mixed in). The caller gates on
 * `supportsOp(engine, STEMS_BATCH_CAPABILITY)`.
 */
export async function proposeStems(
  engine: Pick<PanGlossEngine, "stems">,
  words: readonly string[],
  opts: ProposeOptions = {},
): Promise<Result<ProposeOutcome>> {
  const chunk = Math.min(Math.max(1, opts.chunk ?? STEMS_CHUNK), STEMS_MAX_WORDS);
  const limit = opts.limit ?? STEMS_LIMIT;
  const out: ProposeOutcome = {
    results: [],
    candidates: [],
    undecided: [],
    unavailable: 0,
    cancelled: false,
  };
  let i = 0;
  while (i < words.length) {
    if (opts.signal?.aborted) return { ok: true, value: { ...out, cancelled: true } };
    const slice = words.slice(i, i + chunk);
    const wordCounts = sliceCounts(slice, opts.wordCounts);
    const r = await engine.stems(slice, {
      limit,
      lane: "background",
      timeoutMs: opts.timeoutMs ?? STEMS_TIMEOUT_MS,
      groupByStem: true,
      ...(wordCounts !== undefined ? { wordCounts } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!r.ok) {
      if (r.error.code === "cancelled") return { ok: true, value: { ...out, cancelled: true } };
      return r;
    }
    const { results, stopReason, candidates } = r.value;
    if (stopReason) out.stopReason ??= stopReason;
    const decided: WordStems[] = [];
    for (const w of results) {
      if (w.status === "unavailable") out.unavailable++;
      if (!w.complete && w.choices.length === 0) out.undecided.push(w.word);
      else decided.push(w);
    }
    out.results.push(...decided);
    if (candidates && candidates.length > 0) {
      out.candidates = mergeStemCandidates(out.candidates, candidates, out.results);
    }
    i += results.length;
    if (decided.length > 0 || results.length > 0) opts.onChunk?.(decided, i, out.candidates);
    if (stopReason === "cancelled") return { ok: true, value: { ...out, cancelled: true } };
    // No result and no cancel is refused by the reader; stay safe against an engine that does it anyway.
    if (results.length === 0) break;
  }
  return { ok: true, value: out };
}
