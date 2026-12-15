import type { GuideQueryResult } from "@vern/ui/host";
import type { TextChange } from "../open-documents.ts";
import type { GuideOutline } from "./guide-outline.ts";
import type { GuideLens } from "./guide-run.ts";
import { mapOutline } from "./guide-stale.ts";

/**
 * What the Guide keeps for one open document, in the record `OpenDocuments` makes at open and drops at close.
 * Each field is something on screen (a render memo, ADR 0002), never an engine answer.
 */
export interface GuideState {
  /** The outline last shown, carried through edits until the next read arrives (#264). */
  outline?: GuideOutline;
  /** The document version `outline` is for: a read made for an older version never replaces a newer outline. */
  outlineVersion?: number;
  /** The edits since the version `outline` is for, by the version each made, so a read of an older version can be carried to now. */
  edits: { version: number; changes: readonly TextChange[] }[];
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

export const newGuideState = (): GuideState => ({ omitted: 0, problemRuns: 0, edits: [] });

/** The open project or its grammar changed: a count made under the old grammar must not stay on a lens (#327). */
export function forgetQueryResults<D>(
  docs: { all(): D[] },
  guide: { state(doc: D): GuideState },
): void {
  for (const d of docs.all()) guide.state(d).queries = undefined;
}

/** More edits than this since the last outline are not kept: the outline then waits for a read of its own version. */
const MAX_EDITS = 10_000;

/** An edit of the document, now at `version`: the outline and lenses on screen move with it, and it is kept for a read still on the way. */
export function noteEdit(
  state: GuideState,
  version: number,
  changes: readonly TextChange[],
  mapLenses: (lenses: GuideLens[]) => GuideLens[],
): void {
  if (state.outline) state.outline = mapOutline(state.outline, changes);
  if (state.lenses) state.lenses = mapLenses(state.lenses);
  state.edits.push({ version, changes });
  if (state.edits.length > MAX_EDITS) state.edits.splice(0, state.edits.length - MAX_EDITS);
}

/**
 * A read of the outline made for `readVersion` arrived while the document is at `current` (a read started on the maximum wait
 * finishes after more typing). Its lines are carried through the edits made since, the way the outline on screen is, so a
 * heading typed without a pause shows up. A read older than the outline already shown, or with an edit missing between
 * it and now, changes nothing. Returns the outline to show.
 */
export function adoptOutline(
  state: GuideState,
  read: { outline: GuideOutline; version: number },
  current: number,
): GuideOutline | undefined {
  if (read.version < (state.outlineVersion ?? Number.NEGATIVE_INFINITY)) return state.outline;
  const since = state.edits.filter((e) => e.version > read.version);
  // Every version between the read and now must have its edit, or the carried lines are not this text's.
  const complete =
    since.length === current - read.version &&
    since.every((e, i) => e.version === read.version + 1 + i);
  if (!complete) return state.outline;
  state.outline =
    since.length === 0
      ? read.outline
      : mapOutline(
          read.outline,
          since.flatMap((e) => e.changes),
        );
  state.outlineVersion = read.version;
  state.edits = since;
  return state.outline;
}
