import type { ServeResult } from "../serve-client.ts";
import type { EngineError, Result, WordListsReport } from "../types.ts";

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `wordLists: ${message}` },
});

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** The typed answer of serve op `wordLists` (PanGloss #1328). A reply missing a field, or with a wrong one, fails whole. */
export function mapWordLists(reply: ServeResult): Result<WordListsReport> {
  const {
    language,
    sourceSha256,
    accepted,
    ignored,
    changed,
    documentChanged,
    patchedDocument,
    inputsStamp,
  } = reply;
  if (typeof language !== "string") return bad("language must be a string");
  if (typeof sourceSha256 !== "string") return bad("sourceSha256 must be a string");
  if (!isCount(accepted)) return bad("accepted must be a count");
  if (!isCount(ignored)) return bad("ignored must be a count");
  if (typeof changed !== "boolean") return bad("changed must be a boolean");
  if (
    documentChanged !== undefined &&
    documentChanged !== null &&
    typeof documentChanged !== "boolean"
  )
    return bad("documentChanged must be a boolean");
  if (
    patchedDocument !== undefined &&
    patchedDocument !== null &&
    typeof patchedDocument !== "string"
  )
    return bad("patchedDocument must be a string");
  return {
    ok: true,
    value: {
      language,
      sourceSha256,
      accepted,
      ignored,
      changed,
      ...(typeof documentChanged === "boolean" ? { documentChanged } : {}),
      ...(typeof patchedDocument === "string" ? { patchedDocument } : {}),
      ...(typeof inputsStamp === "string" ? { inputsStamp } : {}),
    },
  };
}
