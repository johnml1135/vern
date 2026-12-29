import type { SearchCoverage } from "./workspace.ts";
import type { WorkspaceWords } from "./workspace-words.ts";

/** What a word scan covered: distinct words kept of those found, files read of files listed. */
export function scanCoverage(
  scan: Pick<WorkspaceWords, "groups" | "truncated" | "filesRead" | "filesOmitted">,
  /** Files among those read whose words could not be read: they were not searched. */
  unreadable = 0,
): SearchCoverage {
  const kept = scan.groups.reduce((n, g) => n + g.wordforms.size, 0);
  return {
    words: { searched: kept, total: kept + scan.truncated },
    files: {
      searched: Math.max(0, scan.filesRead.size - unreadable),
      total: scan.filesRead.size + scan.filesOmitted,
    },
  };
}

/** True when nothing was left out: every word and every file found was covered, and nobody stopped the run. */
export const coverageComplete = (c: SearchCoverage): boolean =>
  !c.stopped && c.words.searched >= c.words.total && c.files.searched >= c.files.total;

const n = (x: number) => x.toLocaleString("en-US");

/**
 * The coverage as the headline of Search, Words and the Word Report says it: the denominator beside the count,
 * never a footnote (#220). `Partial: ` leads when anything was left out. A run stopped while reading cannot
 * say "X of Y files": the files never read, and their words, are unknown.
 */
export function coverageText(c: SearchCoverage, opts: { wordsAtMost?: boolean } = {}): string {
  if (c.stopped?.unreadFiles)
    return `Partial: searched ${n(c.words.searched)} of ${n(c.words.total)} words found in the ${n(c.files.searched)} ${c.files.searched === 1 ? "file" : "files"} read; stopped before the rest were read`;
  const body = `searched ${n(c.words.searched)} of ${opts.wordsAtMost ? "up to " : ""}${n(c.words.total)} words in ${n(c.files.searched)} of ${n(c.files.total)} files`;
  if (coverageComplete(c)) return `${body[0]?.toUpperCase()}${body.slice(1)}`;
  return `Partial: ${body}${c.stopped ? "; stopped before it finished" : ""}`;
}
