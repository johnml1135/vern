// What the extension host needs from this package, and nothing that draws: the sync session, the document authority
// and the wire types. The package index also exports the editor, whose widgets pull the Guide view's CSS,
// which the extension-host bundle must never see.
export { DocAuthority, type DocChange, type LineEdit, normalizeEol } from "./authority.ts";
export type { LiveConfig, VernacularMarks } from "./config.ts";
export { CHECKING_NOTE } from "./diagnostics-cap.ts";
export type * from "./protocol.ts";
export { type DocumentPort, type SessionDeps, SyncSession } from "./session.ts";
export { pageWritingSystems } from "./ws-map.ts";
