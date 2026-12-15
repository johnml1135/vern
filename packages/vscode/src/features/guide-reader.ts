import type { Project } from "@vern/fwmd";
import type { DocumentView, ReaderSpec } from "../open-documents.ts";
import {
  analyseGuide,
  fromPlainRead,
  type GuideAnalysis,
  LARGE_GUIDE_LINES,
  LARGE_READ_MAX_WAIT_MS,
  LARGE_READ_QUIET_MS,
} from "./guide-large.ts";
import type { LargeGuideWorker } from "./guide-large-client.ts";
import { type GuideState, newGuideState } from "./guide-state.ts";

/** A document with this many lines is read in a worker thread, never on the host. */
export const isLargeGuide = (lineCount: number): boolean => lineCount >= LARGE_GUIDE_LINES;

/**
 * How the Grammar Guide is read for `OpenDocuments`: on the host for an ordinary Guide, in a worker (after a quiet
 * period, with a read at least every `LARGE_READ_MAX_WAIT_MS`) for a very large one. Nothing outside this file knows which.
 */
export function guideReader<V extends DocumentView>(
  worker: Pick<LargeGuideWorker, "analyse">,
  project: () => Project,
): ReaderSpec<V, GuideAnalysis, GuideState> {
  return {
    name: "guide",
    eligible: (doc) => doc.view.languageId === "fwmd",
    newState: newGuideState,
    settleMs: (lines) => (isLargeGuide(lines) ? LARGE_READ_QUIET_MS : 0),
    maxWaitMs: (lines) => (isLargeGuide(lines) ? LARGE_READ_MAX_WAIT_MS : Number.POSITIVE_INFINITY),
    async read({ doc, text, lineCount }, signal) {
      if (!isLargeGuide(lineCount)) return analyseGuide(text, project());
      const a = await worker.analyse(doc.key, text, project(), signal);
      return a && { ...a, read: fromPlainRead(a.read, text) };
    },
  };
}
