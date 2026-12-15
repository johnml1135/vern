import type { WireDiagnostic } from "./protocol.ts";

/** What the page is sent at most: it cannot show more than a screenful, and 47,000 of them stalled the host (#264). */
export const MAX_PAGE_DIAGNOSTICS = 2000;

/**
 * Errors first, then document order, at most `max`. The page is told how many findings there are in all, by source:
 * the Guide's own (`fwmd`, with `omitted` the host left out before this) and the others.
 */
export function capDiagnostics(
  items: WireDiagnostic[],
  max = MAX_PAGE_DIAGNOSTICS,
  omitted = 0,
): { items: WireDiagnostic[]; guideTotal: number; otherTotal: number } {
  const guide = items.filter((d) => d.source === GUIDE_SOURCE).length;
  const counts = { guideTotal: guide + omitted, otherTotal: items.length - guide };
  if (items.length <= max) return { items, ...counts };
  const kept = items
    .map((d, i) => ({ d, i }))
    .sort((a, b) => a.d.severity - b.d.severity || a.i - b.i)
    .slice(0, max)
    .map((x) => x.d);
  return { items: kept, ...counts };
}

/** The `source` the host gives the Guide's own findings. */
export const GUIDE_SOURCE = "fwmd";

/** What the page and the status bar say while the first read of a large Guide is on its way (#381). */
export const CHECKING_NOTE = "Checking this large Guide...";

/**
 * What the page says when it shows fewer findings than there are, or that the first read is still running; undefined
 * when it shows them all.
 */
export function findingsNote(
  shown: WireDiagnostic[],
  guideTotal: number | undefined,
  otherTotal: number | undefined,
  checking = false,
): string | undefined {
  if (checking) return CHECKING_NOTE;
  const n = (x: number) => x.toLocaleString("en-US");
  const guideShown = shown.filter((d) => d.source === GUIDE_SOURCE).length;
  const otherShown = shown.length - guideShown;
  const guideAll = guideTotal ?? guideShown;
  const otherAll = otherTotal ?? otherShown;
  if (guideAll > guideShown)
    return `${n(guideShown)} of ${n(guideAll)} Guide findings shown (errors first)${otherAll > 0 ? `, plus ${n(otherAll)} other` : ""}`;
  if (otherAll > otherShown)
    return `${n(otherShown)} of ${n(otherAll)} other findings shown (errors first)`;
  return undefined;
}
