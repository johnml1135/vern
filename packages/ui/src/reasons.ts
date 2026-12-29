/**
 * A PanGloss `reason` code of an undecided answer, said plainly. The one map for every view that shows an
 * answer's reason (Search); an unknown code is shown as it is.
 */
const REASONS: Record<string, string> = {
  "parse.work_limit": "the parse reached its work limit",
  "parse.memory_limit": "the parse reached its memory limit",
  "parse.deadline": "the parse ran out of time",
  "parse.cancelled": "the parse was stopped",
  "confirm.incomplete": "the parse did not finish",
};

export function reasonText(reason: string): string {
  return REASONS[reason] ?? reason;
}
