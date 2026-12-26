import { isObj } from "./internal/util.ts";
import type { ServeResult } from "./serve-client.ts";
import type {
  CoverageState,
  DocumentStatsCoverage,
  DocumentStatsLimits,
  DocumentStatsOutcome,
  DocumentStatsTotals,
  EngineError,
  PartialReason,
  Result,
} from "./types.ts";

/** Maximum UTF-8 byte length PanGloss accepts for `documentStats.documentId`. */
export const DOCUMENT_STATS_MAX_ID_BYTES = 256;

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `documentStats: ${message}` },
});

const isNonNegInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0;

function mapLimits(raw: unknown): DocumentStatsLimits | undefined {
  if (!isObj(raw) || !isNonNegInt(raw.maxBytes) || !isNonNegInt(raw.maxDocs)) return undefined;
  return { maxBytes: raw.maxBytes, maxDocs: raw.maxDocs };
}

function mapCoverage(raw: unknown): DocumentStatsCoverage | undefined {
  if (
    !isObj(raw) ||
    !isNonNegInt(raw.checkedTypes) ||
    !isNonNegInt(raw.incompleteTypes) ||
    !isNonNegInt(raw.pendingTypes) ||
    typeof raw.revision !== "string" ||
    (raw.state !== "complete" && raw.state !== "partial") ||
    !isNonNegInt(raw.tokens) ||
    !isNonNegInt(raw.types) ||
    !isNonNegInt(raw.uncountedTypes) ||
    !isNonNegInt(raw.unparsedTypes)
  ) {
    return undefined;
  }
  const reason: PartialReason | undefined =
    raw.reason === "pending" || raw.reason === "recount" || raw.reason === "cap"
      ? raw.reason
      : undefined;
  return {
    checkedTypes: raw.checkedTypes,
    incompleteTypes: raw.incompleteTypes,
    pendingTypes: raw.pendingTypes,
    ...(reason !== undefined ? { reason } : {}),
    revision: raw.revision,
    state: raw.state as CoverageState,
    tokens: raw.tokens,
    types: raw.types,
    uncountedTypes: raw.uncountedTypes,
    unparsedTypes: raw.unparsedTypes,
  };
}

function mapTotals(raw: unknown): DocumentStatsTotals | undefined {
  if (
    !isObj(raw) ||
    !isNonNegInt(raw.incompleteTypes) ||
    !isNonNegInt(raw.parsedTypes) ||
    !isNonNegInt(raw.tokens) ||
    !isNonNegInt(raw.types) ||
    !isNonNegInt(raw.unparsedTypes)
  ) {
    return undefined;
  }
  return {
    incompleteTypes: raw.incompleteTypes,
    parsedTypes: raw.parsedTypes,
    tokens: raw.tokens,
    types: raw.types,
    unparsedTypes: raw.unparsedTypes,
  };
}

/** Maps a serve `documentStats` reply (`PanGloss v0.55.0`). */
export function mapDocumentStats(reply: ServeResult): Result<DocumentStatsOutcome> {
  const { documentId, open, openDocs, usedBytes, stopReason } = reply;
  if (typeof documentId !== "string") return bad("documentId must be a string");
  if (typeof open !== "boolean") return bad("open must be a boolean");
  if (!isNonNegInt(openDocs)) return bad("openDocs must be a non-negative integer");
  if (!isNonNegInt(usedBytes)) return bad("usedBytes must be a non-negative integer");
  const limits = mapLimits(reply.limits);
  if (!limits) return bad("limits must carry non-negative integers maxBytes and maxDocs");
  if (stopReason !== undefined && stopReason !== null && typeof stopReason !== "string") {
    return bad("stopReason must be a string");
  }
  let coverage: DocumentStatsCoverage | undefined;
  if (reply.coverage !== undefined && reply.coverage !== null) {
    coverage = mapCoverage(reply.coverage);
    if (!coverage) return bad("coverage is malformed");
  }
  let totals: DocumentStatsTotals | undefined;
  if (reply.totals !== undefined && reply.totals !== null) {
    totals = mapTotals(reply.totals);
    if (!totals) return bad("totals is malformed");
  }
  return {
    ok: true,
    value: {
      documentId,
      open,
      openDocs,
      usedBytes,
      limits,
      ...(coverage !== undefined ? { coverage } : {}),
      ...(totals !== undefined ? { totals } : {}),
      ...(typeof stopReason === "string" ? { stopReason } : {}),
    },
  };
}
