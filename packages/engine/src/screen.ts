import { isObj } from "./internal/util.ts";
import type { ServeResult } from "./serve-client.ts";
import type {
  EngineError,
  QueryAnswer,
  QueryMemberStatus,
  QueryStatus,
  Result,
  ScreenResult,
  ScreenRow,
} from "./types.ts";

// Maps a serve `screen` result (serve-protocol.md, "Op `screen`"; screen.md) to the engine's types.

/** The one query vern sends. */
export const QUERY_NAME = "q";

/** serve answers 1..100,000 words a request (`too_many_words` above); a line over 1 MiB is refused. */
export const SCREEN_BATCH_WORDS = 2000;
export const SCREEN_BATCH_BYTES = 800_000;

const isString = (v: unknown): v is string => typeof v === "string";

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `screen: ${message}` },
});

/**
 * The screen cannot answer for this grammar: refused, and not for a `mark.*` code (that is a stale or mistyped
 * id). Search and spell both read a refusal through this, so they agree.
 */
export function screenCannotAnswer(status: QueryStatus): boolean {
  return status.state === "refused" && !(status.code ?? "").startsWith("mark.");
}

function readStatus(reply: ServeResult): QueryStatus | undefined {
  const queries = reply.queries;
  const q = isObj(queries) ? queries[QUERY_NAME] : undefined;
  // A build that was refused may answer no per-query status at all; the build's reason is then the query's.
  const build = isObj(reply.build) && reply.build.status === "refused" ? reply.build : undefined;
  if (!isObj(q)) {
    if (!build) return undefined;
    return {
      state: "refused",
      ...(typeof build.reason === "string" ? { code: build.reason } : {}),
      ...(typeof build.detail === "string" ? { detail: build.detail } : {}),
      members: [],
    };
  }
  const state = q.status;
  if (state !== "followed" && state !== "absent" && state !== "refused") return undefined;
  const members = Array.isArray(q.members)
    ? q.members.filter(isObj).map(
        (m): QueryMemberStatus => ({
          kind: String(m.kind),
          ...(typeof m.id === "string" ? { id: m.id } : {}),
          status: String(m.status),
          ...(typeof m.code === "string" ? { code: m.code } : {}),
          ...(typeof m.matched === "number" ? { matched: m.matched } : {}),
        }),
      )
    : [];
  // A cascade that could not be built refuses the query with its reason; its detail says what was not modelled.
  return {
    state,
    ...(typeof q.code === "string" ? { code: q.code } : {}),
    ...(typeof build?.detail === "string" ? { detail: build.detail } : {}),
    members,
  };
}

/**
 * The code of a `deadline` that stopped the cascade build itself (`build.status` "stopped"), not the word
 * work after it. No smaller request helps, since the next one builds again under the same deadline.
 */
export const BUILD_DEADLINE = "build_deadline";

/**
 * One answer per word. A stopped request (`stopReason`) keeps the rows it reached, and vern never takes
 * those for the whole answer: it is an error with the stop reason as its code. A `deadline` that stopped
 * the build (no rows, nothing kept) has its own code, `build_deadline`; a cancelled build stays `cancelled`.
 */
export function mapScreen(reply: ServeResult, words: string[]): Result<ScreenResult> {
  if (reply.stopReason === "deadline" && isObj(reply.build) && reply.build.status === "stopped") {
    return {
      ok: false,
      error: {
        code: BUILD_DEADLINE,
        message: "screen stopped early: the deadline stopped the cascade build",
      },
    };
  }
  if (typeof reply.stopReason === "string") {
    return {
      ok: false,
      error: {
        code: reply.stopReason,
        message:
          reply.stopReason === "cancelled"
            ? "screen cancelled"
            : `screen stopped early: ${reply.stopReason}`,
      },
    };
  }
  const status = readStatus(reply);
  if (!status) return bad("no status for the query");
  if (!Array.isArray(reply.rows)) return bad("no rows array");
  if (reply.rows.length !== words.length) {
    return bad(`${reply.rows.length} rows for ${words.length} wordforms`);
  }
  const rows: ScreenRow[] = [];
  for (const [at, raw] of reply.rows.entries()) {
    if (!isObj(raw)) return bad(`row ${at} is not an object`);
    // Rows come back in request order; the index and the echoed wordform guard against a shifted list.
    if (raw.index !== at || raw.wordform !== words[at]) {
      return bad(`row ${at} is for ${JSON.stringify(raw.wordform)} at index ${String(raw.index)}`);
    }
    // Rows version 2 (PanGloss #1041) carry no `queries` map: `uses` lists the names that are `maybe`, and
    // `queryReasons` the `undecided` ones that were not refused. A followed query in neither answered `no`.
    // A refused query or build leaves its rows bare; the summary status says so, and its code is the reason.
    // A pre-v2 binary (`vern.pangloss.path`) sends the `queries` map: reading it as v2 would answer `no` for words
    // it did not rule out, so it fails loudly instead.
    if (raw.queries !== undefined) {
      return bad(
        `row ${at} is a rows version 1 row (a queries map); this PanGloss is older than v0.39.25`,
      );
    }
    if (raw.uses !== undefined && !(Array.isArray(raw.uses) && raw.uses.every(isString))) {
      return bad(`row ${at} has a uses that is not a list of names`);
    }
    const uses: unknown[] = Array.isArray(raw.uses) ? raw.uses : [];
    const reasons = isObj(raw.queryReasons) ? raw.queryReasons : {};
    const answer: QueryAnswer =
      status.state === "refused"
        ? "undecided"
        : uses.includes(QUERY_NAME)
          ? "maybe"
          : reasons[QUERY_NAME] !== undefined
            ? "undecided"
            : "no";
    const reason = reasons[QUERY_NAME] ?? status.code;
    const form = raw.form === "written" || raw.form === "lowercase" ? raw.form : undefined;
    rows.push({
      index: at,
      wordform: words[at] as string,
      answer,
      ...(answer === "undecided" && typeof reason === "string" ? { reason } : {}),
      ...(form !== undefined ? { form } : {}),
    });
  }
  return { ok: true, value: { rows, status } };
}

/** Splits `words` into requests of at most `SCREEN_BATCH_WORDS` words and `SCREEN_BATCH_BYTES` of JSON. */
export function screenBatches(words: string[]): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  let bytes = 0;
  for (const w of words) {
    const size = Buffer.byteLength(JSON.stringify(w)) + 1;
    if (cur.length > 0 && (cur.length >= SCREEN_BATCH_WORDS || bytes + size > SCREEN_BATCH_BYTES)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(w);
    bytes += size;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

/** Batches answered in order become one answer: a refused query in any batch refuses it. */
export function joinScreens(parts: ScreenResult[]): ScreenResult {
  const first = parts[0] as ScreenResult;
  const status = parts.find((p) => p.status.state === "refused")?.status ?? first.status;
  const rows: ScreenRow[] = [];
  for (const p of parts) for (const r of p.rows) rows.push({ ...r, index: rows.length });
  return { rows, status };
}
