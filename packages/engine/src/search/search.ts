import type { PanGlossEngine } from "../engine.ts";
import { fail } from "../internal/util.ts";
import { screenCannotAnswer } from "../screen.ts";
import {
  type QueryStatus,
  type Result,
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
}

export const DEFAULT_MAX_CONFIRM = 500;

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
  const screened = await deps.engine.screen(objects, wordforms, signal ? { signal } : {});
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
  let budget = opts.maxConfirm ?? DEFAULT_MAX_CONFIRM;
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
  return { ok: true, value: { hits, counts } };
}
