import { isObj } from "./internal/util.ts";
import type { LexiconDocument } from "./roots/types.ts";
import type {
  Analysis,
  AnalysisDetail,
  CaseForm,
  EngineError,
  Morph,
  MorphKind,
  ParseStatus,
  ReadingMorph,
  Result,
  WordAnalysis,
  WordReadings,
} from "./types.ts";

// Maps a serve `parse` reply to WordAnalysis. Shapes: docs/design/analysis.md F1 (trace-details
// schemaVersion 7); a recorded reply is test/fixtures/indonesian.transcript.jsonl.

type Json = Record<string, unknown>;

const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const text = (v: unknown): { text: string; ws: string } =>
  isObj(v) ? { text: str(v.text), ws: str(v.writingSystem) } : { text: "", ws: "" };

const STATUS: Record<string, ParseStatus> = {
  ok: "ok",
  SKIPPED: "invalid-shape",
  CAP: "cap",
  TIMEOUT: "timeout",
  MEMCAP: "memcap",
};

const KINDS: Record<string, MorphKind> = {
  stem: "stem",
  inflectional: "inflectional",
  derivational: "derivational",
};

function fail(message: string): Result<WordAnalysis> {
  const error: EngineError = { code: "bad_reply", message };
  return { ok: false, error };
}

export function mapMorph(raw: unknown): Morph {
  const m = isObj(raw) ? raw : {};
  const form = text(m.form);
  const gloss = text(m.gloss);
  const id = isObj(m.identity) ? m.identity : {};
  const msa = isObj(m.msa) ? m.msa : {};
  const cat = isObj(msa.category) ? msa.category : undefined;
  const slot = isObj(msa.slot) ? msa.slot : isObj(m.slot) ? m.slot : undefined;
  const supplied = typeof id.suppliedEntry === "string" ? id.suppliedEntry : undefined;
  return {
    form: form.text,
    formWs: form.ws,
    headword: text(m.headword).text,
    gloss: gloss.text,
    glossWs: gloss.ws,
    ...(cat
      ? { category: { abbr: str(cat.abbreviation), name: str(cat.name), id: str(cat.id) } }
      : {}),
    kind: supplied !== undefined ? "stem" : (KINDS[str(msa.kind)] ?? "other"),
    ...(slot
      ? { slot: { id: str(slot.id), name: str(slot.name), optional: slot.optional === true } }
      : {}),
    // `quality: "guessed"` is the expected spelling; the guesser never fired in the recordings.
    guessed: (m.guessedString ?? null) !== null || id.quality === "guessed",
    entryId: str(supplied !== undefined ? id.overridesEntry : id.entryId),
    ...(supplied !== undefined ? { suppliedEntry: supplied } : {}),
    formId: str(id.formId),
    msaId: str(id.msaId),
    ...(typeof id.inflTypeId === "string" ? { inflTypeId: id.inflTypeId } : {}),
    ...(isObj(m.gloss) && typeof m.gloss.sourceId === "string"
      ? { senseId: m.gloss.sourceId }
      : {}),
  };
}

/**
 * Gives each Added stem's root its stem and gloss: the trace names only the entry's id, and the roots document the
 * engine was sent holds the rest.
 */
export function nameSupplied(a: WordAnalysis, doc: LexiconDocument | undefined): WordAnalysis {
  if (!doc || !a.analyses.some((x) => x.morphs.some((m) => m.suppliedEntry !== undefined)))
    return a;
  const name = (m: Morph): Morph => {
    const e = doc.entries.find((x) => x.id === m.suppliedEntry);
    return e
      ? {
          ...m,
          form: e.stem,
          headword: e.stem,
          gloss: e.gloss,
          glossWs: doc.glossLanguage ?? "",
        }
      : m;
  };
  return { ...a, analyses: a.analyses.map((x) => ({ ...x, morphs: x.morphs.map(name) })) };
}

/** `reply` is a serve `result` line for `parse` with `traceDetails:true`. */
export function mapFull(word: string, reply: Json): Result<WordAnalysis> {
  const status = STATUS[str(reply.status)];
  if (!status) return fail(`unknown parse status ${JSON.stringify(reply.status)}`);
  const detail = reply.result;
  if (!isObj(detail) || !isObj(detail.result)) return fail("trace-details result is missing");
  const search = isObj(detail.search) ? detail.search : {};
  const rawAnalyses = Array.isArray(detail.result.analyses) ? detail.result.analyses : [];
  const analyses: Analysis[] = rawAnalyses.map((a, i) => {
    const r = isObj(a) ? a : {};
    const morphs = (Array.isArray(r.morphs) ? r.morphs : []).map(mapMorph);
    return {
      id: str(r.analysisId, `analysis-${i}`),
      index: typeof r.index === "number" ? r.index : i,
      surface: str(r.surface),
      morphs,
      guessed: morphs.some((x) => x.guessed),
    };
  });
  return {
    ok: true,
    value: build(word, "full", status, analyses, {
      ...identity(reply),
      ...caseForm(reply),
      signature: str(detail.result.signature) || undefined,
      guessed: reply.guessed === true || detail.result.guessed === true,
      workSteps: num(reply.workSteps),
      elapsedMs: Math.round(num(search.elapsedNs) / 1e6),
    }),
  };
}

/** `reply` is a serve `result` line for a plain `parse`: `result` is `"<word>\t<signature>\n"`. */
export function mapLight(word: string, reply: Json): Result<WordAnalysis> {
  const status = STATUS[str(reply.status)];
  if (!status) return fail(`unknown parse status ${JSON.stringify(reply.status)}`);
  if (typeof reply.result !== "string") return fail("plain parse result is not a string");
  const tab = reply.result.indexOf("\t");
  const signature = (tab < 0 ? "" : reply.result.slice(tab + 1)).replace(/\r?\n$/, "");
  return {
    ok: true,
    value: build(word, "light", status, [], {
      ...identity(reply),
      ...caseForm(reply),
      signature,
      guessed: reply.guessed === true,
      workSteps: num(reply.workSteps),
      elapsedMs: 0,
    }),
  };
}

/** `reply` is a serve `result` line for a parse with `analyses: true` (untraced): `analyses[].morphs[]` hold ids. */
export function mapReadings(word: string, reply: Json): Result<WordReadings> {
  const status = STATUS[str(reply.status)];
  if (!status) return fail(`unknown parse status ${JSON.stringify(reply.status)}`) as Result<never>;
  if (!Array.isArray(reply.analyses)) return fail("parse reply has no analyses") as Result<never>;
  const readings: ReadingMorph[][] = [];
  for (const a of reply.analyses) {
    if (!isObj(a) || !Array.isArray(a.morphs))
      return fail("a reading has no morphs") as Result<never>;
    readings.push(
      a.morphs.filter(isObj).map((m) => ({
        form: str(m.form),
        msa: str(m.msa),
        ...(typeof m.inflType === "string" ? { inflType: m.inflType } : {}),
        ...(typeof m.suppliedEntry === "string" ? { suppliedEntry: m.suppliedEntry } : {}),
        ...(typeof m.overridesEntry === "string" ? { overridesEntry: m.overridesEntry } : {}),
      })),
    );
  }
  const unavailable = Array.isArray(reply.unavailable) ? reply.unavailable.length : 0;
  return {
    ok: true,
    value: {
      word,
      status: status === "ok" && readings.length === 0 && unavailable === 0 ? "no-parse" : status,
      capped: status === "cap",
      readings,
      unavailable,
      ...caseForm(reply),
    },
  };
}

const caseForm = (reply: Json): { form?: CaseForm } =>
  reply.form === "written" || reply.form === "lowercase" ? { form: reply.form } : {};

const identity = (reply: Json): { grammarId?: string; configHash?: string } => ({
  ...(typeof reply.grammarId === "string" ? { grammarId: reply.grammarId } : {}),
  ...(typeof reply.configHash === "string" ? { configHash: reply.configHash } : {}),
});

const num = (v: unknown): number => (typeof v === "number" ? v : 0);

function build(
  word: string,
  detail: AnalysisDetail,
  status: ParseStatus,
  analyses: Analysis[],
  extra: {
    signature?: string | undefined;
    guessed: boolean;
    workSteps: number;
    elapsedMs: number;
    grammarId?: string;
    configHash?: string;
    form?: CaseForm;
  },
): WordAnalysis {
  // `ok` with nothing parsed is no-parse; a plain parse says so with the signature `-`.
  const parsed = detail === "full" ? analyses.length > 0 : extra.signature !== "-";
  return {
    word,
    detail,
    status: status === "ok" && !parsed ? "no-parse" : status,
    analyses,
    ...(extra.signature !== undefined ? { signature: extra.signature } : {}),
    capped: status === "cap",
    guessed: extra.guessed,
    workSteps: extra.workSteps,
    elapsedMs: extra.elapsedMs,
    ...(extra.grammarId !== undefined ? { grammarId: extra.grammarId } : {}),
    ...(extra.configHash !== undefined ? { configHash: extra.configHash } : {}),
    ...(extra.form !== undefined ? { form: extra.form } : {}),
  };
}
