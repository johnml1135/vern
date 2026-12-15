// What the extension host needs of a very large Guide, computed off the host thread (#264). Pure, so the worker and the
// tests run the same code. The result is small on purpose: a 5 MB parse has tens of thousands of findings and blocks, and
// copying the whole parse back to the host would stall it as much as parsing there.
import { type Finding, type Project, readGuide } from "@vern/fwmd";
import { GUIDE_PARSE } from "./guide-format.ts";
import { type GuideOutline, guideOutline } from "./guide-outline.ts";
import { readStartLines } from "./guide-sync.ts";

/** A Guide with this many lines is read in a worker. */
export const LARGE_GUIDE_LINES = 50_000;
/** The findings the host shows for one large Guide; the rest are counted. */
export const MAX_LARGE_FINDINGS = 2000;

export interface LargeGuideAnalysis {
  isExport: boolean;
  /** At most MAX_LARGE_FINDINGS, errors first and then in document order. */
  findings: Finding[];
  /** All findings, shown or not. */
  total: number;
  outline: GuideOutline;
  /** The first editor line of each block, for scroll sync. */
  startLines: number[];
}

const RANK = { error: 0, warning: 1, suggestion: 2 } as const;

export function analyseLargeGuide(text: string, project: Project): LargeGuideAnalysis {
  const read = readGuide(text, { ...GUIDE_PARSE, exportProject: project });
  const all = read.document.findings;
  const findings =
    all.length <= MAX_LARGE_FINDINGS
      ? all
      : all
          .map((f, i) => ({ f, i }))
          .sort((a, b) => (RANK[a.f.severity] ?? 2) - (RANK[b.f.severity] ?? 2) || a.i - b.i)
          .slice(0, MAX_LARGE_FINDINGS)
          .map((x) => x.f);
  return {
    isExport: read.isExport,
    findings,
    total: all.length,
    outline: guideOutline(text),
    startLines: readStartLines(read),
  };
}

/** The message pair between the host and the worker. */
export interface LargeRequest {
  id: number;
  text: string;
  project: Project;
}
export type LargeReply =
  | { id: number; ok: true; analysis: LargeGuideAnalysis }
  | { id: number; ok: false; error: string };
