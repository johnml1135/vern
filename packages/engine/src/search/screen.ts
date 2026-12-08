import type { Result } from "../types.ts";
import type { ScreenObject } from "./query.ts";

export type QueryAnswer = "maybe" | "no" | "undecided";

/** The screen's answer for one wordform. `index` is its position in the list sent. */
export interface QueryScreenRow {
  index: number;
  wordform: string;
  answer: QueryAnswer;
  /** Present for `undecided`: the screen's stable reason code. */
  reason?: string;
}

/** One queried object as the screen resolved it (summary `queries.q.members`). */
export interface QueryMemberStatus {
  kind: string;
  id?: string;
  status: string;
  code?: string;
  /** How many grammar objects the id marked. */
  matched?: number;
}

/**
 * How the screen took the query. `refused`: one object could not be followed (a stale or mistyped id
 * is `mark.unknown-id`), so every row is `undecided`; `absent`: every object is missing, every row `no`.
 */
export interface QueryStatus {
  state: "followed" | "absent" | "refused";
  code?: string;
  members: QueryMemberStatus[];
}

export interface QueryScreenResult {
  rows: QueryScreenRow[];
  status: QueryStatus;
  /** The screening binary's build id, to compare with the engine's. */
  build?: string;
}

export interface QueryScreenOptions {
  signal?: AbortSignal;
}

/**
 * The one thing PanGloss's `screen --query` does for search: for ORed objects, answer
 * maybe|no|undecided per wordform, and say how the query was taken. `CliQueryScreen` is the subprocess
 * adapter; the service op (PanGloss #958) replaces it with another implementation and nothing else changes.
 */
export interface QueryScreen {
  /** The grammar it reads, when it has one; compared with the engine's loaded project. */
  readonly grammar?: string;
  screen(
    objects: ScreenObject[],
    wordforms: string[],
    opts?: QueryScreenOptions,
  ): Promise<Result<QueryScreenResult>>;
}
