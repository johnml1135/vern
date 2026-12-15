// A very large Guide read off the host thread (#264). Pure, so the worker and the tests run the same code. The read
// comes back as plain data (copying it costs the host tens of milliseconds, parsing it seconds).
import {
  type Finding,
  type FwmdDocument,
  type GuideRead,
  type Project,
  readGuide,
} from "@vern/fwmd";
import { GUIDE_PARSE } from "./guide-format.ts";
import { type GlossLabel, glossLabelLines } from "./guide-labels.ts";
import { type GuideOutline, guideOutline } from "./guide-outline.ts";
import { readStartLines } from "./guide-sync.ts";

/** A Guide with this many lines is read in a worker. */
export const LARGE_GUIDE_LINES = 50_000;
/** A large read starts only after the document has been still this long (#433). */
export const LARGE_READ_QUIET_MS = 1500;
/** Typing that never pauses that long still gets one read this often (#433). */
export const LARGE_READ_MAX_WAIT_MS = 10_000;
/** The findings the host shows for one large Guide. */
export const MAX_LARGE_FINDINGS = 2000;

/**
 * A Guide read as plain data, safe to copy between threads: the parsed document, and for a whole-Guide export the
 * converted text and its line map (a function cannot be copied). A document's text is the host's own, so it is not sent.
 */
export interface PlainRead {
  document: FwmdDocument;
  isExport: boolean;
  text?: string;
  /** For an export: the input line of each line of `text`. */
  lineMap?: number[];
}

export function toPlainRead(read: GuideRead): PlainRead {
  if (!read.isExport) return { document: read.document, isExport: false };
  const lines = read.text.split("\n").length;
  return {
    document: read.document,
    isExport: true,
    text: read.text,
    lineMap: Array.from({ length: lines }, (_, i) => read.sourceLine(i)),
  };
}

/** The read again on the host, for the input `text` it was made from. */
export function fromPlainRead(plain: PlainRead, text: string): GuideRead {
  const map = plain.lineMap;
  if (!plain.isExport || !map)
    return { document: plain.document, text, isExport: false, sourceLine: (l) => l };
  const last = map.length - 1;
  return {
    document: plain.document,
    text: plain.text ?? text,
    isExport: true,
    sourceLine: (line) => map[Math.min(Math.max(line, 0), last)] ?? 0,
  };
}

/** The findings a host shows for a large Guide: at most MAX_LARGE_FINDINGS, errors first, then in document order. */
export function capFindings(all: readonly Finding[], max = MAX_LARGE_FINDINGS): Finding[] {
  if (all.length <= max) return [...all];
  return all
    .map((f, i) => ({ f, i }))
    .sort((a, b) => (RANK[a.f.severity] ?? 2) - (RANK[b.f.severity] ?? 2) || a.i - b.i)
    .slice(0, max)
    .map((x) => x.f);
}

/** What every feature of the Guide reads for one version of a document: the parse, the outline, the block lines and the gloss numbers. */
export interface GuideAnalysis {
  read: GuideRead;
  outline: GuideOutline;
  /** The first editor line of each block, for scroll sync. */
  startLines: number[];
  /** The number of each gloss fence, for the live editor. */
  labels: GlossLabel[];
}

/** A `GuideAnalysis` as plain data, safe to copy out of the worker. */
export interface LargeGuideAnalysis extends Omit<GuideAnalysis, "read"> {
  read: PlainRead;
}

const RANK = { error: 0, warning: 1, suggestion: 2 } as const;

export function analyseGuide(text: string, project: Project): GuideAnalysis {
  const read = readGuide(text, { ...GUIDE_PARSE, exportProject: project });
  return {
    read,
    outline: guideOutline(text),
    startLines: readStartLines(read),
    labels: glossLabelLines(read.document, read.text, read.sourceLine),
  };
}

export function analyseLargeGuide(text: string, project: Project): LargeGuideAnalysis {
  const a = analyseGuide(text, project);
  return { ...a, read: toPlainRead(a.read) };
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
