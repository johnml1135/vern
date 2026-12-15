import type { GuideQueryResult } from "@vern/ui/host";
import type { GuideOutline } from "./guide-outline.ts";
import type { GuideLens } from "./guide-run.ts";

/**
 * What the Guide keeps for one open document, in the record `OpenDocuments` makes at open and drops at close.
 * Each field is something on screen (a render memo, ADR 0002), never an engine answer.
 */
export interface GuideState {
  /** The outline last shown, carried through edits until the next read arrives (#264). */
  outline?: GuideOutline;
  /** The lenses last shown, carried the same way. */
  lenses?: GuideLens[];
  /** How many of the document's findings the cap on a large Guide left out of its diagnostics. */
  omitted: number;
  /** The document version the first read of a large Guide is being waited for (#381); undefined once findings arrived. */
  checking?: number;
  /** The last query results, for the "Run query" lenses; used only for the same version (#14). */
  queries?: { version: number; results: readonly GuideQueryResult[] };
  /** Counts the Problems refreshes of this document, so an older one never publishes over a newer one. */
  problemRuns: number;
}

export const newGuideState = (): GuideState => ({ omitted: 0, problemRuns: 0 });

/** The open project or its grammar changed: a count made under the old grammar must not stay on a lens (#327). */
export function forgetQueryResults<D>(
  docs: { all(): D[] },
  guide: { state(doc: D): GuideState },
): void {
  for (const d of docs.all()) guide.state(d).queries = undefined;
}
