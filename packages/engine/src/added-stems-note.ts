// What Search cannot do yet with Added stems (vern#592, PanGloss #1582). No imports but types: the webview uses it too.
import type { LexiconDocument } from "./roots/types.ts";

export const ADDED_STEMS_NOTE =
  "Words built on stems you added in Vern are not found by Search yet.";

/** The Added stems PanGloss is handed for a project: the roots file's active entries. */
export const stemsInForce = (doc: LexiconDocument | undefined): number =>
  doc?.entries.filter((e) => e.state === "active").length ?? 0;
