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

/**
 * The one thing PanGloss's `screen --query` does for search: for ORed objects, answer
 * maybe|no|undecided per wordform. `CliQueryScreen` is the subprocess adapter; the service op
 * (PanGloss #958) replaces it with another implementation of this interface and nothing else changes.
 */
export interface QueryScreen {
  screen(objects: ScreenObject[], wordforms: string[]): Promise<Result<QueryScreenRow[]>>;
}
