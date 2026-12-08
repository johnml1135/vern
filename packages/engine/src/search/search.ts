import type { PanGlossEngine } from "../engine.ts";
import type { Result, SearchAnswer, SearchHit } from "../types.ts";
import { samePath } from "./path.ts";
import { compileQuery, matchingAnalyses } from "./query.ts";
import type { QueryScreen } from "./screen.ts";

export interface SearchDeps {
  screen: QueryScreen;
  /** Loaded with the same grammar the screen reads; confirms survivors with `analyze`. */
  engine: Pick<PanGlossEngine, "analyze" | "state">;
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

const fail = <T>(code: string, message: string): Result<T> => ({
  ok: false,
  error: { code, message },
});

/**
 * Pass the same path to the engine's `loadProject` and to the screen. When the extension opens a
 * project through `openProject`, that is the handle's `cachedPath` for both (L17), never the original.
 * The two are compared after normalising (absolute, symlinks, Windows case); a mismatch is
 * `grammar_mismatch` and is raised before the screen runs.
 *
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
  const st = deps.engine.state;
  const loaded = st.kind === "ready" ? st : undefined;
  if (deps.screen.grammar && loaded && !samePath(loaded.project, deps.screen.grammar)) {
    return fail(
      "grammar_mismatch",
      `the screen reads ${deps.screen.grammar}, the engine loaded ${loaded.project}`,
    );
  }
  const screened = await deps.screen.screen(objects, wordforms, signal ? { signal } : {});
  if (!screened.ok) return screened;
  const { rows, status, build } = screened.value;

  if (status.state !== "followed") {
    const members = status.members
      .map((m) => `${m.kind} ${m.id ?? ""}: ${m.status}${m.code ? ` (${m.code})` : ""}`)
      .join("; ");
    return fail(
      status.state === "refused" ? "query_refused" : "query_absent",
      status.state === "refused"
        ? `the screen refused the query (${status.code ?? "unknown"}); check the ids: ${members}`
        : `no queried object is in the grammar: ${members}`,
    );
  }
  if (build && loaded?.engine?.build && loaded.engine.build !== build) {
    return fail("engine_mismatch", `the screen ran ${build}, the engine is ${loaded.engine.build}`);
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
    } else if (
      parsed.value.capped ||
      !["ok", "no-parse", "invalid-shape"].includes(parsed.value.status)
    ) {
      keep(row.wordform, answer, "confirm.incomplete");
    } else {
      counts.no++;
    }
  }
  if (signal?.aborted) return fail("cancelled", "search cancelled");
  return { ok: true, value: { hits, counts } };
}
