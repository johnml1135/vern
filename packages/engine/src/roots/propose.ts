import type { PanGlossEngine } from "../engine.ts";
import { type Result, STEMS_MAX_LIMIT, STEMS_MAX_WORDS, type WordStems } from "../types.ts";

/** Words per `stems` request: the PanGloss lead's 25 to 50, so the first rows show fast and a cancel lands between chunks. */
export const STEMS_CHUNK = 40;

export interface ProposeOptions {
  /** Words per request, 1 to `STEMS_MAX_WORDS`. Default `STEMS_CHUNK`. */
  chunk?: number;
  /** Choices per word; the Root finder asks 5. */
  limit?: number;
  signal?: AbortSignal;
  /** Called with each request's finished results, in order, as they arrive. */
  onChunk?: (results: WordStems[]) => void;
}

export interface ProposeOutcome {
  /** The words answered, in input order. */
  results: WordStems[];
  /** Words a request stopped on even when sent alone (deadline): no proposal, never a "no root". */
  undecided: string[];
  /** The first stop reason seen (`deadline`, ...). */
  stopReason?: string;
  /** The run was cancelled; `results` is what finished before. */
  cancelled: boolean;
}

/**
 * Asks `stems` for every word in chunks. A stopped request returns its finished prefix; the run resumes with
 * the rest of the chunk. A word that stops with nothing finished even when it leads a request is `undecided`
 * and the run goes on past it. An engine error ends the run as that error (no partial list is mixed in).
 * The caller gates on `supportsOp(engine, "stems")`.
 */
export async function proposeStems(
  engine: Pick<PanGlossEngine, "stems">,
  words: readonly string[],
  opts: ProposeOptions = {},
): Promise<Result<ProposeOutcome>> {
  const chunk = Math.min(Math.max(1, opts.chunk ?? STEMS_CHUNK), STEMS_MAX_WORDS);
  const limit = opts.limit ?? STEMS_MAX_LIMIT;
  const out: ProposeOutcome = { results: [], undecided: [], cancelled: false };
  let i = 0;
  while (i < words.length) {
    if (opts.signal?.aborted) return { ok: true, value: { ...out, cancelled: true } };
    const slice = words.slice(i, i + chunk);
    const r = await engine.stems(slice, { limit, ...(opts.signal ? { signal: opts.signal } : {}) });
    if (!r.ok) {
      if (r.error.code === "cancelled") return { ok: true, value: { ...out, cancelled: true } };
      return r;
    }
    const { results, complete, stopReason } = r.value;
    if (stopReason) out.stopReason ??= stopReason;
    if (results.length > 0) {
      out.results.push(...results);
      opts.onChunk?.(results);
    }
    if (stopReason === "cancelled") return { ok: true, value: { ...out, cancelled: true } };
    if (results.length > 0) i += results.length;
    else if (complete) i += slice.length;
    else {
      // The first word of the request cannot finish within the bounds even alone.
      out.undecided.push(slice[0] as string);
      i += 1;
    }
  }
  return { ok: true, value: out };
}
