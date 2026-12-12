/**
 * A `reason` code of a maybe or undecided answer, said plainly. The one map for every view that shows an
 * answer's reason (Search, the Guide's live queries); an unknown code is shown as it is.
 */
const REASONS: Record<string, string> = {
  "confirm.limit": "not parsed: over the limit set for this view",
  "confirm.stopped": "not parsed: the search was stopped first",
  "confirm.incomplete": "the parse did not finish",
  deadline: "the screen ran out of time",
};

/** `confirm.<code>` that has no sentence of its own is a parse that failed with that engine code. */
export function reasonText(reason: string): string {
  const known = REASONS[reason];
  if (known) return known;
  if (reason.startsWith("confirm.")) return `the parse failed (${reason.slice("confirm.".length)})`;
  if (reason.startsWith("construct."))
    return `the screen cannot decide this kind of word (${reason})`;
  return reason;
}
