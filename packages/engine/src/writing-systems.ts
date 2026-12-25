import type { WsInfo } from "@vern/fieldworks/types";
import type { ReadyInfo, ReadyWritingSystem } from "./types.ts";

function toWsInfo(
  w: ReadyWritingSystem,
  kind: "vern" | "analysis",
  index: number,
  hasExplicitDefault: boolean,
): WsInfo {
  const rtl = w.direction === "rtl";
  const hasLdml =
    w.direction !== undefined ||
    w.defaultFont !== undefined ||
    w.exemplar !== undefined ||
    w.auxiliary !== undefined ||
    w.punctuation !== undefined;
  return {
    id: w.tag,
    kind,
    rtl,
    ...(w.direction !== undefined ? { direction: w.direction } : {}),
    ...(w.defaultFont !== undefined ? { fontFamily: w.defaultFont } : {}),
    isDefault: hasExplicitDefault ? w.default === true : index === 0,
    ...(w.exemplar !== undefined ? { exemplar: w.exemplar } : {}),
    ...(w.auxiliary !== undefined ? { auxiliary: w.auxiliary } : {}),
    ...(w.punctuation !== undefined ? { punctuation: w.punctuation } : {}),
    ldml: hasLdml ? "project" : "none",
  };
}

/**
 * Maps PanGloss `ready.writingSystems` (v0.52.0 `#1745`, including LDML `exemplar`, `auxiliary`, and
 * `punctuation` arrays) into `WsInfo[]` without re-parsing `.fwdata` or LDML files on disk.
 * Returns `undefined` when `ready` carries no `writingSystems` (for example XML grammars or older servers).
 */
export function wsInfoFromReady(
  ready: Pick<ReadyInfo, "writingSystems"> | undefined,
): WsInfo[] | undefined {
  const ws = ready?.writingSystems;
  if (!ws) return undefined;
  const vernHasDefault = ws.vernacular.some((x) => x.default !== undefined);
  const analysisHasDefault = ws.analysis.some((x) => x.default !== undefined);
  return [
    ...ws.vernacular.map((w, i) => toWsInfo(w, "vern", i, vernHasDefault)),
    ...ws.analysis.map((w, i) => toWsInfo(w, "analysis", i, analysisHasDefault)),
  ];
}
