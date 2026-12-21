import { isObj } from "../internal/util.ts";
import type { ServeResult } from "../serve-client.ts";
import {
  CLASSIFY_BUCKETS,
  type ClassifyBucket,
  type ClassifyOutcome,
  type ClassifyResult,
  type ClassifySummary,
  type EngineError,
  type Result,
} from "../types.ts";

// Maps the serve `classify` reply (PanGloss serve-protocol.md, "Op `classify`").

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `classify: ${message}` },
});

const isBucket = (v: unknown): v is ClassifyBucket =>
  typeof v === "string" && (CLASSIFY_BUCKETS as readonly string[]).includes(v);

function mapNormalized(raw: unknown): ClassifyResult["normalized"] {
  if (!isObj(raw) || typeof raw.text !== "string") return undefined;
  const applied = Array.isArray(raw.appliedEquivalences)
    ? raw.appliedEquivalences.filter((e): e is string => typeof e === "string")
    : undefined;
  return {
    text: raw.text,
    ...(applied && applied.length > 0 ? { appliedEquivalences: applied } : {}),
  };
}

function mapSummary(raw: unknown): ClassifySummary | undefined {
  if (!isObj(raw) || !Array.isArray(raw.buckets)) return undefined;
  const n = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);
  const totalTokens = n(raw.totalTokens);
  const totalTypes = n(raw.totalTypes);
  const processedTokens = n(raw.processedTokens);
  const processedTypes = n(raw.processedTypes);
  if (
    totalTokens === undefined ||
    totalTypes === undefined ||
    processedTokens === undefined ||
    processedTypes === undefined
  )
    return undefined;
  const buckets: ClassifySummary["buckets"] = [];
  for (const b of raw.buckets) {
    if (
      !isObj(b) ||
      !isBucket(b.bucket) ||
      typeof b.types !== "number" ||
      typeof b.tokens !== "number"
    )
      return undefined;
    buckets.push({
      bucket: b.bucket,
      ...(typeof b.ruleId === "string" ? { ruleId: b.ruleId } : {}),
      types: b.types,
      tokens: b.tokens,
    });
  }
  return { totalTokens, totalTypes, processedTokens, processedTypes, buckets };
}

/**
 * The results of a `classify` reply. A stop (`stopReason` `cancelled` or `timed_out`) answers the processed prefix with
 * `complete: false`; any other reply must hold exactly one result per asked word, each with a bucket (a name this Vern does not know is kept as `futureBucket` under `unknown`).
 */
export function mapClassify(reply: ServeResult, asked: number): Result<ClassifyOutcome> {
  const { results } = reply;
  if (!Array.isArray(results)) return bad("no results");
  const complete = reply.complete !== false;
  if (complete ? results.length !== asked : results.length > asked)
    return bad(`expected ${complete ? "" : "at most "}${asked} results, got ${results.length}`);
  const out: ClassifyResult[] = [];
  for (const raw of results) {
    if (!isObj(raw) || typeof raw.bucket !== "string") return bad("a result lacks a bucket");
    const normalized = mapNormalized(raw.normalized);
    out.push({
      // A bucket a newer PanGloss added is shown as Unknown with its name, not an error for the whole batch.
      bucket: isBucket(raw.bucket) ? raw.bucket : "unknown",
      ...(isBucket(raw.bucket) ? {} : { futureBucket: raw.bucket }),
      ...(typeof raw.source === "string" ? { source: raw.source } : {}),
      ...(typeof raw.ruleId === "string" ? { ruleId: raw.ruleId } : {}),
      ...(typeof raw.language === "string" ? { language: raw.language } : {}),
      ...(isObj(raw.evidence) ? { evidence: raw.evidence } : {}),
      ...(normalized ? { normalized } : {}),
    });
  }
  const summary = mapSummary(reply.summary);
  return {
    ok: true,
    value: {
      results: out,
      complete,
      ...(typeof reply.stopReason === "string" ? { stopReason: reply.stopReason } : {}),
      ...(typeof reply.inputsStamp === "string" ? { inputsStamp: reply.inputsStamp } : {}),
      ...(summary ? { summary } : {}),
    },
  };
}
