import type { PanGlossEngine } from "../engine.ts";
import { fail } from "../internal/util.ts";
import { BUILD_DEADLINE, joinScreens, screenCannotAnswer } from "../screen.ts";
import {
  type QueryStatus,
  type Result,
  type ScreenObject,
  type ScreenResult,
  type ScreenRow,
  SETTLED_STATUSES,
  type SearchAnswer,
  type SearchHit,
} from "../types.ts";
import { compileQuery, matchingAnalyses } from "./query.ts";

export interface SearchDeps {
  /** Screens the wordforms, then confirms the survivors with `analyze`: one serve, one grammar. */
  engine: Pick<PanGlossEngine, "analyze" | "screen">;
}

export interface SearchOptions {
  /** Survivors confirmed with a parse at most; the rest keep the screen's answer, reason `confirm.limit`. */
  maxConfirm?: number;
  /** Checked before the screen, during it and between analyses; the result is `cancelled`. */
  signal?: AbortSignal;
  /** Entries whose matches count only through these MSAs (lowercase ids); see `resolveQuery`. */
  restrict?: ReadonlyMap<string, ReadonlySet<string>>;
}

export type SearchCounts = Record<SearchAnswer, number>;

export interface SearchOutcome {
  /** Every wordform not answered `no`, in input order. */
  hits: SearchHit[];
  counts: SearchCounts;
  /** Words left `undecided` (reason `deadline`) because even a one-word screen hit the serve deadline. */
  deadlineSettled: number;
  /** Parses (`analyze`) the confirmation spent, so a caller screening in batches can share one budget. */
  parsed: number;
}

export const DEFAULT_MAX_CONFIRM = 500;

/**
 * Screens `words`. A request the serve stopped with `deadline` is split in half and each half retried,
 * down to one word. A single word that still hits the deadline is an `undecided` row with reason
 * `deadline` (counted in `tally.settled`), never a failure of the whole search.
 *
 * `build_deadline` is not split: the deadline stopped the cascade build, so a smaller request would only
 * rebuild it. That request's words are settled as `undecided`/`deadline` rows, never `no`.
 *
 * Any other error, and a cancel between halves, ends the search. A stopped request is an error, so the
 * engine never caches one (#105).
 *
 * Requests are capped at `2 * ceil(log2 n) + 8` a call: one slow word costs about 2 log2 n (one failed
 * request per level and the sibling that succeeds), so the cap leaves room for a few slow words, while a
 * serve that stops every request ends after a few dozen waits, not 2n. Past the cap the words left are
 * settled as `deadline` rows. If no request at all was answered, the result is the `deadline` error:
 * nothing then says how the query was taken, and a status is never invented.
 */
async function screenSplitting(
  engine: SearchDeps["engine"],
  objects: ScreenObject[],
  words: string[],
  signal: AbortSignal | undefined,
  tally: { settled: number },
): Promise<Result<ScreenResult>> {
  const leaves: { rows: ScreenRow[]; status?: QueryStatus }[] = [];
  let budget = 2 * Math.ceil(Math.log2(Math.max(words.length, 2))) + 8;
  const settle = (part: string[]) => {
    tally.settled += part.length;
    leaves.push({
      rows: part.map((wordform) => ({
        index: 0,
        wordform,
        answer: "undecided" as const,
        reason: "deadline",
      })),
    });
  };
  const go = async (part: string[]): Promise<Result<void>> => {
    if (signal?.aborted) return fail("cancelled", "search cancelled");
    if (budget <= 0) {
      settle(part);
      return { ok: true, value: undefined };
    }
    budget--;
    const r = await engine.screen(objects, part, signal ? { signal } : {});
    if (r.ok) {
      leaves.push(r.value);
      return { ok: true, value: undefined };
    }
    if (r.error.code === BUILD_DEADLINE) {
      // Settled, not split. A sibling part after this one rebuilds on purpose; the request budget bounds it.
      settle(part);
      return { ok: true, value: undefined };
    }
    if (r.error.code !== "deadline") return r;
    if (part.length === 1) {
      settle(part);
      return { ok: true, value: undefined };
    }
    const mid = part.length >> 1;
    const first = await go(part.slice(0, mid));
    if (!first.ok) return first;
    return go(part.slice(mid));
  };
  const done = await go(words);
  if (!done.ok) return done;
  const answered = leaves.filter((l): l is ScreenResult => l.status !== undefined);
  if (answered.length === 0) {
    return fail("deadline", "screen stopped early: deadline, and no part of it was answered");
  }
  const status = joinScreens(answered).status;
  const rows: ScreenRow[] = [];
  for (const l of leaves) for (const r of l.rows) rows.push({ ...r, index: rows.length });
  return { ok: true, value: { rows, status } };
}

/**
 * Why the screen answered nothing. A `mark.*` code is about the ids (a stale or mistyped one); any other
 * code is the screen unable to answer for this grammar (a construct its FST does not model, a spent
 * budget), where every wordform is `undecided` and the ids are not the cause.
 */
function refusal(status: QueryStatus, members: string): string {
  const named = status.code ?? "unknown";
  const detail = status.detail;
  return !screenCannotAnswer(status)
    ? `the screen refused the query (${named}); check the ids: ${members}`
    : `the screen cannot answer for this grammar (${named}${detail ? `: ${detail}` : ""}); no wordform was ruled out`;
}

/**
 * Morpheme search: screen the wordforms against the query, then parse each survivor and keep the
 * analyses that use a queried object. A `no` from the screen is final. A refused query (a stale id)
 * or one whose objects are all absent is an error, never `no`, and nothing is parsed. A survivor no
 * analysis uses becomes `no`, relative to the engine's analyze budget: a capped or failed parse
 * keeps the screen's answer with a `confirm.*` reason.
 */
export async function searchMorphemes(
  deps: SearchDeps,
  query: unknown,
  wordforms: string[],
  opts: SearchOptions = {},
): Promise<Result<SearchOutcome>> {
  const compiled = compileQuery(query);
  if (!compiled.ok) return compiled;
  const objects = compiled.value;
  const signal = opts.signal;
  const tally = { settled: 0 };
  const screened = await screenSplitting(deps.engine, objects, wordforms, signal, tally);
  if (!screened.ok) return screened;
  const { rows, status } = screened.value;

  if (status.state !== "followed") {
    const members = status.members
      .map((m) => `${m.kind} ${m.id ?? ""}: ${m.status}${m.code ? ` (${m.code})` : ""}`)
      .join("; ");
    return fail(
      status.state === "refused" ? "query_refused" : "query_absent",
      status.state === "refused"
        ? refusal(status, members)
        : `no queried object is in the grammar: ${members}`,
    );
  }
  const counts: SearchCounts = { confirmed: 0, maybe: 0, no: 0, undecided: 0 };
  const hits: SearchHit[] = [];
  const confirmBudget = opts.maxConfirm ?? DEFAULT_MAX_CONFIRM;
  let budget = confirmBudget;
  const keep = (wordform: string, answer: "maybe" | "undecided", reason: string | undefined) => {
    counts[answer]++;
    hits.push({ wordform, answer, ...(reason ? { reason } : {}), analyses: [] });
  };

  for (const row of rows) {
    if (signal?.aborted) return fail("cancelled", "search cancelled");
    if (row.answer === "no") {
      counts.no++;
      continue;
    }
    const answer = row.answer;
    if (budget <= 0) {
      keep(row.wordform, answer, "confirm.limit");
      continue;
    }
    budget--;
    const parsed = await deps.engine.analyze(row.wordform, {
      detail: "full",
      ...(signal ? { signal } : {}),
    });
    if (!parsed.ok) {
      if (signal?.aborted) return fail("cancelled", "search cancelled");
      keep(row.wordform, answer, `confirm.${parsed.error.code}`);
      continue;
    }
    const used = matchingAnalyses(parsed.value.analyses, objects, opts.restrict);
    if (used.length > 0) {
      counts.confirmed++;
      hits.push({ wordform: row.wordform, answer: "confirmed", analyses: used });
    } else if (parsed.value.capped || !SETTLED_STATUSES.includes(parsed.value.status)) {
      keep(row.wordform, answer, "confirm.incomplete");
    } else {
      counts.no++;
    }
  }
  if (signal?.aborted) return fail("cancelled", "search cancelled");
  return {
    ok: true,
    value: {
      hits,
      counts,
      deadlineSettled: tally.settled,
      parsed: confirmBudget - Math.max(budget, 0),
    },
  };
}
