// What a search by word class or by meaning leaves out in a project with Added stems (vern#707). No imports but
// types: the webview uses it too.
import type { LexiconDocument } from "./roots/types.ts";

export const ADDED_STEMS_NOTE =
  "Words on stems you added in Vern were not looked at: a search by word class or meaning does not cover them yet. To find one's words, pick the stem from the list.";

/** The ids of the Added stems PanGloss is handed for a project: the roots file's active entries. */
export const addedStemIds = (doc: LexiconDocument | undefined): ReadonlySet<string> =>
  new Set(doc?.entries.filter((e) => e.state === "active").map((e) => e.id));
