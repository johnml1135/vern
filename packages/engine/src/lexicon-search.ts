import { isObj } from "./internal/util.ts";
import type { ServeResult } from "./serve-client.ts";
import type {
  EngineError,
  LexiconFacetCounts,
  LexiconMatchedField,
  LexiconMatchKind,
  LexiconMorphemeKind,
  LexiconSearchOutcome,
  LexiconSearchRow,
  MatchedSpan,
  Result,
} from "./types.ts";

const KINDS = new Set<LexiconMorphemeKind>([
  "root",
  "prefix",
  "suffix",
  "infix",
  "clitic",
  "circumfix",
  "affix",
]);

const MATCHED_FIELDS = new Set<LexiconMatchedField>([
  "form",
  "allomorph",
  "citationForm",
  "gloss",
  "feature",
]);

const MATCH_KINDS = new Set<LexiconMatchKind>(["exact", "prefix", "substring", "fuzzy"]);

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `lexiconSearch: ${message}` },
});

function optString(v: unknown): string | undefined | null {
  if (v === undefined || v === null) return undefined;
  return typeof v === "string" ? v : null;
}

function optStringArray(v: unknown): string[] | undefined | null {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return null;
  return v;
}

function optStringRecord(v: unknown): Record<string, string> | undefined | null {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) return null;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (typeof val !== "string") return null;
    out[k] = val;
  }
  return out;
}

function mapSpans(raw: unknown): MatchedSpan[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: MatchedSpan[] = [];
  for (const item of raw) {
    if (
      !isObj(item) ||
      typeof item.start !== "number" ||
      typeof item.end !== "number" ||
      !Number.isInteger(item.start) ||
      !Number.isInteger(item.end) ||
      item.start < 0 ||
      item.end < item.start
    )
      return undefined;
    out.push({ start: item.start, end: item.end });
  }
  return out;
}

function mapRow(raw: unknown): LexiconSearchRow | undefined {
  if (!isObj(raw)) return undefined;
  if (typeof raw.kind !== "string" || !KINDS.has(raw.kind as LexiconMorphemeKind)) return undefined;
  if (typeof raw.form !== "string") return undefined;
  if (
    typeof raw.matchedField !== "string" ||
    !MATCHED_FIELDS.has(raw.matchedField as LexiconMatchedField)
  )
    return undefined;
  const matchedSpans = mapSpans(raw.matchedSpans);
  if (!matchedSpans) return undefined;
  if (typeof raw.score !== "number" || !Number.isFinite(raw.score)) return undefined;
  const allomorphs = optStringArray(raw.allomorphs);
  if (allomorphs === null) return undefined;
  const features = optStringArray(raw.features);
  if (features === null) return undefined;

  const entryGuid = optString(raw.entryGuid);
  const senseGuid = optString(raw.senseGuid);
  const msaGuid = optString(raw.msaGuid);
  const lexemeForm = optString(raw.lexemeForm);
  const headword = optString(raw.headword);
  const citationForm = optString(raw.citationForm);
  const gloss = optString(raw.gloss);
  const glossWs = optString(raw.glossWs);
  const glosses = optStringRecord(raw.glosses);
  const category = optString(raw.category);
  const slot = optString(raw.slot);
  let homograph: number | undefined;
  if (raw.homograph !== undefined && raw.homograph !== null) {
    if (typeof raw.homograph !== "number" || !Number.isInteger(raw.homograph) || raw.homograph < 0)
      return undefined;
    homograph = raw.homograph;
  }
  let matchKind: LexiconMatchKind | undefined;
  if (raw.matchKind !== undefined && raw.matchKind !== null) {
    if (typeof raw.matchKind !== "string" || !MATCH_KINDS.has(raw.matchKind as LexiconMatchKind))
      return undefined;
    matchKind = raw.matchKind as LexiconMatchKind;
  }
  if (
    entryGuid === null ||
    senseGuid === null ||
    msaGuid === null ||
    lexemeForm === null ||
    headword === null ||
    citationForm === null ||
    gloss === null ||
    glossWs === null ||
    glosses === null ||
    category === null ||
    slot === null
  )
    return undefined;

  return {
    ...(entryGuid !== undefined ? { entryGuid } : {}),
    ...(senseGuid !== undefined ? { senseGuid } : {}),
    ...(msaGuid !== undefined ? { msaGuid } : {}),
    kind: raw.kind as LexiconMorphemeKind,
    form: raw.form,
    ...(lexemeForm !== undefined ? { lexemeForm } : {}),
    ...(headword !== undefined ? { headword } : {}),
    ...(homograph !== undefined ? { homograph } : {}),
    ...(citationForm !== undefined ? { citationForm } : {}),
    ...(allomorphs !== undefined ? { allomorphs } : {}),
    ...(gloss !== undefined ? { gloss } : {}),
    ...(glossWs !== undefined ? { glossWs } : {}),
    ...(glosses !== undefined ? { glosses } : {}),
    ...(category !== undefined ? { category } : {}),
    ...(slot !== undefined ? { slot } : {}),
    ...(features !== undefined ? { features } : {}),
    ...(matchKind !== undefined ? { matchKind } : {}),
    matchedField: raw.matchedField as LexiconMatchedField,
    matchedSpans,
    score: raw.score,
  };
}

function mapCountRecord(raw: unknown): Record<string, number> | undefined {
  if (!isObj(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return undefined;
    out[k] = v;
  }
  return out;
}

function mapCounts(raw: unknown): LexiconFacetCounts | undefined {
  if (!isObj(raw)) return undefined;
  const kind = mapCountRecord(raw.kind);
  const category = mapCountRecord(raw.category);
  const slot = mapCountRecord(raw.slot);
  if (!kind || !category || !slot) return undefined;
  return { kind, category, slot };
}

/** Maps a serve `lexiconSearch` reply (`PanGloss #1310` v1+v2, v0.46.0). */
export function mapLexiconSearch(reply: ServeResult): Result<LexiconSearchOutcome> {
  if (!Array.isArray(reply.rows)) return bad("rows must be a list");
  const rows: LexiconSearchRow[] = [];
  for (const raw of reply.rows) {
    const row = mapRow(raw);
    if (!row) return bad("a row is malformed");
    rows.push(row);
  }
  if (
    typeof reply.totalMatched !== "number" ||
    !Number.isInteger(reply.totalMatched) ||
    reply.totalMatched < 0
  )
    return bad("totalMatched must be a non-negative integer");
  let didYouMean: string | null;
  if (reply.didYouMean === undefined || reply.didYouMean === null) didYouMean = null;
  else if (typeof reply.didYouMean === "string") didYouMean = reply.didYouMean;
  else return bad("didYouMean must be a string or null");
  const counts = mapCounts(reply.counts);
  if (!counts) return bad("counts is malformed");
  const stopReason = optString(reply.stopReason);
  if (stopReason === null) return bad("stopReason must be a string");
  return {
    ok: true,
    value: {
      rows,
      totalMatched: reply.totalMatched,
      didYouMean,
      counts,
      ...(stopReason !== undefined ? { stopReason } : {}),
    },
  };
}
