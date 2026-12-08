import type { PanGlossEngine } from "../engine.ts";
import type { Result, SearchAnswer, SearchHit } from "../types.ts";
import { compileQuery, confirmable, matchingAnalyses } from "./query.ts";
import type { QueryScreen } from "./screen.ts";

export interface SearchDeps {
  screen: QueryScreen;
  /** Loaded with the same grammar the screen reads; confirms survivors with `analyze`. */
  engine: Pick<PanGlossEngine, "analyze">;
}

export interface SearchOptions {
  /** Survivors confirmed with a parse at most; the rest keep the screen's answer, reason `confirm.limit`. */
  maxConfirm?: number;
}

export type SearchCounts = Record<SearchAnswer, number>;

export interface SearchOutcome {
  /** Every wordform not answered `no`, in input order. */
  hits: SearchHit[];
  counts: SearchCounts;
}

export const DEFAULT_MAX_CONFIRM = 500;

/**
 * Morpheme search: screen the wordforms against the query, then parse each survivor and keep the
 * analyses that use a queried object. A `no` from the screen is final; a survivor no analysis uses
 * becomes `no`; one the parse cannot settle keeps the screen's answer with a `confirm.*` reason.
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
  const allConfirmable = objects.every(confirmable);
  const screened = await deps.screen.screen(objects, wordforms);
  if (!screened.ok) return screened;

  const counts: SearchCounts = { confirmed: 0, maybe: 0, no: 0, undecided: 0 };
  const hits: SearchHit[] = [];
  let budget = opts.maxConfirm ?? DEFAULT_MAX_CONFIRM;
  const keep = (wordform: string, answer: "maybe" | "undecided", reason: string | undefined) => {
    counts[answer]++;
    hits.push({ wordform, answer, ...(reason ? { reason } : {}), analyses: [] });
  };

  for (const row of screened.value) {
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
    const parsed = await deps.engine.analyze(row.wordform, { detail: "full" });
    if (!parsed.ok) {
      keep(row.wordform, answer, `confirm.${parsed.error.code}`);
      continue;
    }
    const used = matchingAnalyses(parsed.value.analyses, objects);
    if (used.length > 0) {
      counts.confirmed++;
      hits.push({ wordform: row.wordform, answer: "confirmed", analyses: used });
    } else if (
      parsed.value.capped ||
      (parsed.value.status !== "ok" &&
        parsed.value.status !== "no-parse" &&
        parsed.value.status !== "invalid-shape")
    ) {
      keep(row.wordform, answer, "confirm.incomplete");
    } else if (!allConfirmable) {
      keep(row.wordform, answer, "confirm.unsupported-kind");
    } else {
      counts.no++;
    }
  }
  return { ok: true, value: { hits, counts } };
}
