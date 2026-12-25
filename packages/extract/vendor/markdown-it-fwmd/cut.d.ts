/**
 * `'yes'`: a piece may start at the line. `'no'`: it may not, or this function cannot tell (always safe).
 * `'need-earlier-lines'`: lineAt() gave `undefined` for a line before it that decides the answer.
 */
export type CutAnswer = 'yes' | 'no' | 'need-earlier-lines';
/** A line of the file without its line end, counted from 1; `undefined` when the caller does not have it. */
export type LineAt = (line: number) => string | undefined;
/**
 * Whether a piece for readBlock(), advanceDivs() and readDefinitions() may start at `line`.
 *
 * The line must be outside any fenced code block, HTML block and front matter: this function does not look for
 * them. advanceDivs() returns the fence that is open; the caller knows the others from its own reading.
 */
export declare function canCutBefore(line: number, lineAt: LineAt): CutAnswer;
/**
 * Whether replacing `prevText` with `nextText` (at the same `offset` and `bodyStart`) cannot change any CommonMark,
 * GFM table, FWMD block rule, or `DELIMITER_ROW` decision affecting `findCuts()`. When this returns `true` and
 * `findCuts(prevText, at)` returned `[]`, `findCuts(nextText, at)` is guaranteed to return `[]`.
 *
 * If the offset of the run itself changed from the previous call, do not call this function (pass through to `findCuts`).
 */
export declare function canSkipFindCuts(prevText: string, nextText: string, at?: {
    offset?: number;
    bodyStart?: number;
}): boolean;
