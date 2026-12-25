import type { ServeResult } from "./serve-client.ts";
import type { EngineError, LexiconSuppliedRootsOutcome, Result } from "./types.ts";

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `lexiconSuppliedRoots: ${message}` },
});

/** Maps a serve `lexiconSuppliedRoots` reply (`PanGloss #1688`, v0.53.0). */
export function mapLexiconSuppliedRoots(reply: ServeResult): Result<LexiconSuppliedRootsOutcome> {
  const { complete, ids, stopReason } = reply;
  if (typeof complete !== "boolean") return bad("complete must be a boolean");
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string"))
    return bad("ids must be a list of strings");
  if (stopReason !== undefined && stopReason !== null && typeof stopReason !== "string")
    return bad("stopReason must be a string");
  return {
    ok: true,
    value: {
      complete,
      ids,
      ...(typeof stopReason === "string" ? { stopReason } : {}),
    },
  };
}
