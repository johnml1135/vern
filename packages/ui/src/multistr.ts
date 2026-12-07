import type { MultiStr, WsInfo } from "@vern/fieldworks/types";

export interface Piece {
  ws: string;
  text: string;
}

/**
 * The strings of `ms` to show. Vernacular: every vernacular writing system the string has, in
 * project order. Analysis (L5): the chosen one, else the default, else the first the string has.
 */
export function piecesOf(
  ms: MultiStr | undefined,
  list: readonly WsInfo[],
  kind: "vern" | "analysis",
  chosen?: string,
): Piece[] {
  if (!ms) return [];
  const present = Object.entries(ms).filter(([, t]) => t !== "");
  if (present.length === 0) return [];
  const ofKind = list.filter((w) => w.kind === kind && ms[w.id]);
  if (kind === "vern") {
    const found = ofKind.map((w) => ({ ws: w.id, text: ms[w.id] as string }));
    if (found.length > 0) return found;
  } else {
    const pick = (chosen && ofKind.find((w) => w.id === chosen)) || ofKind.find((w) => w.isDefault);
    const w = pick || ofKind[0];
    if (w) return [{ ws: w.id, text: ms[w.id] as string }];
  }
  const [ws, text] = present[0] as [string, string];
  return [{ ws, text }];
}
