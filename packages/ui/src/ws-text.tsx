import type { WsInfo } from "@vern/fieldworks/types";
import type { CSSProperties, ReactNode } from "react";

/** The WsInfo for an id; an unknown id renders as plain left-to-right text. */
export function wsOf(list: readonly WsInfo[], id: string): WsInfo | undefined {
  return list.find((w) => w.id === id);
}

/** The project's default vernacular writing system, else the first one. */
export function defaultVern(list: readonly WsInfo[]): WsInfo | undefined {
  const vern = list.filter((w) => w.kind === "vern");
  return vern.find((w) => w.isDefault) ?? vern[0];
}

export function wsStyle(ws: WsInfo | undefined): CSSProperties | undefined {
  return ws?.fontFamily ? { fontFamily: `"${ws.fontFamily}", var(--vern-font)` } : undefined;
}

/**
 * Text in one writing system: language, direction and font on the span. In a right-to-left system
 * the text sits in a `<bdi>` so a marker such as `-a` or `meⁿ-` stays at its own edge of the morph
 * and does not jump to the other side of its neighbours (analysis.md F3).
 */
export function WsText({
  ws,
  id,
  children,
  className,
}: {
  ws: WsInfo | undefined;
  id: string;
  children: string;
  className?: string;
}) {
  const rtl = ws?.rtl === true;
  const inner: ReactNode = rtl ? <bdi>{children}</bdi> : children;
  return (
    <span
      className={className}
      lang={id || undefined}
      dir={rtl ? "rtl" : "ltr"}
      style={wsStyle(ws)}
    >
      {inner}
    </span>
  );
}
