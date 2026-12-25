import type { CasePolicy } from "../config/types.ts";
import type { PanGlossEngine } from "../engine.ts";
import { fail } from "../internal/util.ts";
import type { LexiconDocument } from "../roots/types.ts";
import { BUILD_DEADLINE, joinScreens, screenCannotAnswer } from "../screen.ts";
import {
  type Analysis,
  type CaseForm,
  type QueryStatus,
  type Result,
  type ScreenObject,
  type ScreenResult,
  type ScreenRow,
  SETTLED_STATUSES,
  type SearchAnswer,
} from "../types.ts";
import { compileQuery, matchingAnalyses, readingUses } from "./query.ts";
import type { Lexicon } from "./resolve.ts";

/** The ids of the Added stems PanGloss is handed for a project: the roots file's active entries. */
export const addedStemIds = (doc: LexiconDocument | undefined): ReadonlySet<string> =>
  new Set(doc?.entries.filter((e) => e.state === "active").map((e) => e.id));

export interface SearchDeps {
  /**
   * Screens the wordforms, then settles the survivors with `readings` (untraced) and traces the confirmed ones with
   * `analyze`: one serve, one grammar.
   */
  engine: Pick<PanGlossEngine, "analyze" | "readings" | "screen">;
  /** The ids of the Added stems this PanGloss was handed (`addedStemIds`). */
  addedStems?: ReadonlySet<string>;
}

export type SearchCounts = Record<SearchAnswer, number>;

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
  engine: Pick<PanGlossEngine, "screen">,
  objects: ScreenObject[],
  words: string[],
  signal: AbortSignal | undefined,
  tally: { settled: number },
  casePolicy?: CasePolicy,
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
    const r = await engine.screen(objects, part, {
      lane: "background",
      ...(casePolicy !== undefined ? { casePolicy } : {}),
      ...(signal ? { signal } : {}),
    });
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

/** The screen's rows for a query, once the status says the query was followed. */
export interface Screened {
  objects: ScreenObject[];
  /** One row per word sent, in order. */
  rows: ScreenRow[];
  /** Words left `undecided` (reason `deadline`) because even a one-word screen hit the serve deadline. */
  deadlineSettled: number;
}

/**
 * The screen half of a morpheme search: every wordform against the query. A refused query (a stale id) or one
 * whose objects are all absent is an error, never `no`. A `no` row is final; every other row is a survivor
 * that only a parse (`confirmWord`) can settle.
 */
export async function screenMorphemes(
  deps: Pick<SearchDeps, "addedStems"> & { engine: Pick<PanGlossEngine, "screen"> },
  query: unknown,
  wordforms: string[],
  signal?: AbortSignal,
  casePolicy?: CasePolicy,
): Promise<Result<Screened>> {
  const compiled = compileQuery(query);
  if (!compiled.ok) return compiled;
  const objects = compiled.value;
  const tally = { settled: 0 };
  const screened = await screenSplitting(
    deps.engine,
    objects,
    wordforms,
    signal,
    tally,
    casePolicy,
  );
  if (!screened.ok) return screened;
  const { rows, status } = screened.value;
  // An Added stem is absent from the screen's grammar, which then leaves words open for the parse (PanGloss#1582).
  // A stem since removed is as absent as one never added: it fails like any other entry the grammar does not hold.
  const removed = objects.some(
    (o) => o.mayBeAbsent && deps.addedStems?.has(o.id as string) === false,
  );
  const open = status.state === "absent" && !removed && rows.some((r) => r.answer !== "no");
  if (status.state !== "followed" && !open) {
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
  return { ok: true, value: { objects, rows, deadlineSettled: tally.settled } };
}

/** What a parse of one survivor settled. */
export type Confirmed =
  /** A reading of the word uses a queried object; `analyses` are the traced ones that do (empty when the trace failed). */
  | { kind: "used"; analyses: Analysis[]; form?: CaseForm }
  /** The parse finished and no reading uses it. */
  | { kind: "no" }
  /** The parse failed or did not finish: the screen's answer stands, with this reason. */
  | { kind: "kept"; reason: string; form?: CaseForm };

export interface ConfirmOptions {
  signal?: AbortSignal | undefined;
  /**
   * Trace a confirmed word for its morph line (default). `false` settles it from the untraced parse alone: a
   * `used` word with no `analyses`, traced later by `traceWord` only when a row shows it (#284).
   */
  trace?: boolean | undefined;
  /** Entries whose matches count only through these MSAs (lowercase ids); see `resolveQuery`. */
  restrict?: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  /** Case policy forwarded to `parse` (`PanGloss #1584`). */
  casePolicy?: CasePolicy | undefined;
}

/**
 * The traced analyses of a word that use the queried objects: the headwords and glosses a result row shows (#284).
 * A failed trace is an empty list (the word stays confirmed with no morph line); a cancel is the `cancelled` error.
 */
export async function traceWord(
  deps: Pick<SearchDeps, "engine" | "addedStems">,
  objects: ScreenObject[],
  wordform: string,
  opts: Pick<ConfirmOptions, "signal" | "restrict" | "casePolicy"> = {},
): Promise<Result<Analysis[]>> {
  const { signal } = opts;
  const traced = await deps.engine.analyze(wordform, {
    detail: "full",
    lane: "background",
    ...(opts.casePolicy !== undefined ? { casePolicy: opts.casePolicy } : {}),
    ...(signal ? { signal } : {}),
  });
  if (signal?.aborted) return fail("cancelled", "search cancelled");
  return {
    ok: true,
    value: traced.ok ? matchingAnalyses(traced.value.analyses, objects, opts.restrict) : [],
  };
}

/**
 * The confirming half (#221): an untraced parse of one survivor (`readings`, ids only, two orders of magnitude
 * cheaper than a trace), matched against the queried objects. A word that uses them is then traced (`traceWord`) for
 * the headwords and glosses the results show, unless `trace` is false. A capped, failed or unprojectable parse is `kept` with a `confirm.*`
 * reason, never `no`. A cancel is the `cancelled` error.
 */
export async function confirmWord(
  deps: SearchDeps & { lexicon: Pick<Lexicon, "entryOfForm"> },
  objects: ScreenObject[],
  wordform: string,
  opts: ConfirmOptions = {},
): Promise<Result<Confirmed>> {
  const { signal } = opts;
  const parsed = await deps.engine.readings(wordform, {
    lane: "background",
    ...(opts.casePolicy !== undefined ? { casePolicy: opts.casePolicy } : {}),
    ...(signal ? { signal } : {}),
  });
  if (signal?.aborted) return fail("cancelled", "search cancelled");
  if (!parsed.ok)
    return { ok: true, value: { kind: "kept", reason: `confirm.${parsed.error.code}` } };
  const form = parsed.value.form;
  const used = parsed.value.readings.some((r) =>
    readingUses(r, objects, (f) => deps.lexicon.entryOfForm(f), opts.restrict),
  );
  if (used) {
    if (opts.trace === false)
      return {
        ok: true,
        value: { kind: "used", analyses: [], ...(form !== undefined ? { form } : {}) },
      };
    const traced = await traceWord(deps, objects, wordform, opts);
    if (!traced.ok) return traced;
    return {
      ok: true,
      value: { kind: "used", analyses: traced.value, ...(form !== undefined ? { form } : {}) },
    };
  }
  if (
    parsed.value.capped ||
    parsed.value.unavailable > 0 ||
    !SETTLED_STATUSES.includes(parsed.value.status)
  )
    return {
      ok: true,
      value: {
        kind: "kept",
        reason: "confirm.incomplete",
        ...(form !== undefined ? { form } : {}),
      },
    };
  return { ok: true, value: { kind: "no" } };
}
