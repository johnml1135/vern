import type { WireDiagnostic } from "./protocol.ts";

/** What the page is sent at most: it cannot show more than a screenful, and 47,000 of them stalled the host (#264). */
export const MAX_PAGE_DIAGNOSTICS = 2000;

/** Errors first, then document order, at most `max`; `total` is the full count so the page can say more exist. */
export function capDiagnostics(
  items: WireDiagnostic[],
  max = MAX_PAGE_DIAGNOSTICS,
): { items: WireDiagnostic[]; total: number } {
  if (items.length <= max) return { items, total: items.length };
  const rank = (d: WireDiagnostic) => d.severity;
  const kept = items
    .map((d, i) => ({ d, i }))
    .sort((a, b) => rank(a.d) - rank(b.d) || a.i - b.i)
    .slice(0, max)
    .map((x) => x.d);
  return { items: kept, total: items.length };
}

/** What the page says when it shows fewer findings than the document has; undefined when it shows them all. */
export function findingsNote(shown: number, total: number | undefined): string | undefined {
  if (total === undefined || total <= shown) return undefined;
  return `${shown.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} findings shown (errors first)`;
}
