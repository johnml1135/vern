import { isObj, optString } from "./internal/util.ts";
import type { ServeResult } from "./serve-client.ts";
import type {
  EngineError,
  GenerateAllomorph,
  GenerateLimits,
  GenerateMorphemeSpan,
  GenerateMorphSpans,
  GenerateOutcome,
  GenerateRuleRef,
  GenerateSeed,
  GenerateSpanRun,
  GenerateStep,
  GenerateSurface,
  GenerateUnattributedSpan,
  Result,
} from "./types.ts";

const ROLES = new Set(["root", "nonHead", "rule"]);

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `generate: ${message}` },
});

const isNonNegInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0;

function optNullableString(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  return typeof v === "string" ? v : undefined;
}

function mapPair(raw: unknown): [number, number] | undefined {
  if (!Array.isArray(raw) || raw.length !== 2) return undefined;
  const [a, b] = raw;
  if (!isNonNegInt(a) || !isNonNegInt(b) || b < a) return undefined;
  return [a, b];
}

function mapRuleRef(raw: unknown): GenerateRuleRef | undefined {
  if (!isObj(raw)) return undefined;
  const kind = optNullableString(raw.kind);
  const id = optNullableString(raw.id);
  const name = optNullableString(raw.name);
  const guid = optNullableString(raw.guid);
  if (kind === undefined || id === undefined || name === undefined || guid === undefined)
    return undefined;
  return { kind, id, name, guid };
}

function mapStep(raw: unknown): GenerateStep | undefined {
  if (
    !isObj(raw) ||
    typeof raw.stratum !== "string" ||
    typeof raw.input !== "string" ||
    typeof raw.output !== "string"
  )
    return undefined;
  const rule = mapRuleRef(raw.rule);
  if (!rule) return undefined;
  let subrule: number | null | undefined;
  if (raw.subrule !== undefined) {
    if (raw.subrule !== null && (typeof raw.subrule !== "number" || !Number.isInteger(raw.subrule)))
      return undefined;
    subrule = raw.subrule;
  }
  return {
    stratum: raw.stratum,
    rule,
    input: raw.input,
    output: raw.output,
    ...(subrule !== undefined ? { subrule } : {}),
  };
}

function mapSpanRun(raw: unknown): GenerateSpanRun | undefined {
  if (!isObj(raw)) return undefined;
  const segments = mapPair(raw.segments);
  if (!segments) return undefined;
  let offsets: [number, number] | null = null;
  if (raw.offsets !== null && raw.offsets !== undefined) {
    const o = mapPair(raw.offsets);
    if (!o) return undefined;
    offsets = o;
  }
  return { segments, offsets };
}

function mapMorphemeSpan(raw: unknown): GenerateMorphemeSpan | undefined {
  if (!isObj(raw) || !isNonNegInt(raw.item)) return undefined;
  let spans: GenerateSpanRun[] | null = null;
  if (raw.spans !== null && raw.spans !== undefined) {
    if (!Array.isArray(raw.spans)) return undefined;
    spans = [];
    for (const s of raw.spans) {
      const mapped = mapSpanRun(s);
      if (!mapped) return undefined;
      spans.push(mapped);
    }
  }
  const reason = optNullableString(raw.reason);
  if (reason === undefined) return undefined;
  let rule: GenerateRuleRef | null = null;
  if (raw.rule !== null && raw.rule !== undefined) {
    const r = mapRuleRef(raw.rule);
    if (!r) return undefined;
    rule = r;
  }
  return { item: raw.item, spans, reason, rule };
}

function mapUnattributedSpan(raw: unknown): GenerateUnattributedSpan | undefined {
  if (!isObj(raw) || typeof raw.reason !== "string") return undefined;
  const segments = mapPair(raw.segments);
  if (!segments) return undefined;
  let offsets: [number, number] | null = null;
  if (raw.offsets !== null && raw.offsets !== undefined) {
    const o = mapPair(raw.offsets);
    if (!o) return undefined;
    offsets = o;
  }
  let rule: GenerateRuleRef | null = null;
  if (raw.rule !== null && raw.rule !== undefined) {
    const r = mapRuleRef(raw.rule);
    if (!r) return undefined;
    rule = r;
  }
  return { segments, offsets, reason: raw.reason, rule };
}

function mapMorphSpans(raw: unknown): GenerateMorphSpans | undefined {
  if (
    !isObj(raw) ||
    !isNonNegInt(raw.derivations) ||
    !isNonNegInt(raw.segmentCount) ||
    !Array.isArray(raw.morphemes) ||
    !Array.isArray(raw.unattributed)
  )
    return undefined;
  const morphemes: GenerateMorphemeSpan[] = [];
  for (const m of raw.morphemes) {
    const mapped = mapMorphemeSpan(m);
    if (!mapped) return undefined;
    morphemes.push(mapped);
  }
  const unattributed: GenerateUnattributedSpan[] = [];
  for (const u of raw.unattributed) {
    const mapped = mapUnattributedSpan(u);
    if (!mapped) return undefined;
    unattributed.push(mapped);
  }
  return {
    derivations: raw.derivations,
    segmentCount: raw.segmentCount,
    morphemes,
    unattributed,
  };
}

function mapSurface(raw: unknown): GenerateSurface | undefined {
  if (!isObj(raw) || typeof raw.surface !== "string" || !isNonNegInt(raw.derivations))
    return undefined;
  const out: GenerateSurface = {
    surface: raw.surface,
    derivations: raw.derivations,
  };
  if (raw.attested !== undefined) {
    if (raw.attested !== null && typeof raw.attested !== "boolean") return undefined;
    out.attested = raw.attested;
  }
  if (raw.steps !== undefined) {
    if (!Array.isArray(raw.steps)) return undefined;
    const steps: GenerateStep[] = [];
    for (const s of raw.steps) {
      const mapped = mapStep(s);
      if (!mapped) return undefined;
      steps.push(mapped);
    }
    out.steps = steps;
  }
  if (raw.stepsUnresolved !== undefined) {
    if (typeof raw.stepsUnresolved !== "boolean") return undefined;
    out.stepsUnresolved = raw.stepsUnresolved;
  }
  if (raw.alternatives !== undefined) {
    if (!Array.isArray(raw.alternatives)) return undefined;
    const alts: GenerateStep[][] = [];
    for (const alt of raw.alternatives) {
      if (!Array.isArray(alt)) return undefined;
      const steps: GenerateStep[] = [];
      for (const s of alt) {
        const mapped = mapStep(s);
        if (!mapped) return undefined;
        steps.push(mapped);
      }
      alts.push(steps);
    }
    out.alternatives = alts;
  }
  if (raw.normalized !== undefined) {
    const normalized = optNullableString(raw.normalized);
    if (normalized === undefined) return undefined;
    out.normalized = normalized;
  }
  if (raw.morphSpans !== undefined) {
    if (!Array.isArray(raw.morphSpans)) return undefined;
    const morphSpans: GenerateMorphSpans[] = [];
    for (const ms of raw.morphSpans) {
      const mapped = mapMorphSpans(ms);
      if (!mapped) return undefined;
      morphSpans.push(mapped);
    }
    out.morphSpans = morphSpans;
  }
  return out;
}

function mapAllomorph(raw: unknown): GenerateAllomorph | undefined {
  if (!isObj(raw) || typeof raw.role !== "string" || !ROLES.has(raw.role)) return undefined;
  const entryGuid = optNullableString(raw.entryGuid);
  const msaGuid = optNullableString(raw.msaGuid);
  const formGuid = optNullableString(raw.formGuid);
  const shape = optNullableString(raw.shape);
  const ruleName = optNullableString(raw.ruleName);
  if (
    entryGuid === undefined ||
    msaGuid === undefined ||
    formGuid === undefined ||
    shape === undefined ||
    ruleName === undefined
  )
    return undefined;
  let allomorphId: number | null = null;
  if (raw.allomorphId !== null && raw.allomorphId !== undefined) {
    if (!isNonNegInt(raw.allomorphId)) return undefined;
    allomorphId = raw.allomorphId;
  }
  return {
    role: raw.role as GenerateAllomorph["role"],
    entryGuid,
    msaGuid,
    allomorphId,
    formGuid,
    shape,
    ruleName,
  };
}

function mapSeed(raw: unknown): GenerateSeed | undefined {
  if (
    !isObj(raw) ||
    typeof raw.seedKey !== "string" ||
    typeof raw.traceTruncated !== "boolean" ||
    !Array.isArray(raw.allomorphs) ||
    !Array.isArray(raw.surfaces)
  )
    return undefined;
  const allomorphs: GenerateAllomorph[] = [];
  for (const a of raw.allomorphs) {
    const mapped = mapAllomorph(a);
    if (!mapped) return undefined;
    allomorphs.push(mapped);
  }
  const surfaces: GenerateSurface[] = [];
  for (const s of raw.surfaces) {
    const mapped = mapSurface(s);
    if (!mapped) return undefined;
    surfaces.push(mapped);
  }
  return {
    seedKey: raw.seedKey,
    allomorphs,
    surfaces,
    traceTruncated: raw.traceTruncated,
  };
}

function mapLimits(raw: unknown): GenerateLimits | undefined {
  if (
    !isObj(raw) ||
    !isNonNegInt(raw.generationCap) ||
    !isNonNegInt(raw.maxSeeds) ||
    !isNonNegInt(raw.maxTraceSteps)
  )
    return undefined;
  return {
    generationCap: raw.generationCap,
    maxSeeds: raw.maxSeeds,
    maxTraceSteps: raw.maxTraceSteps,
  };
}

/** Maps a serve `generate` reply (`PanGloss`, v0.46.0). */
export function mapGenerate(reply: ServeResult): Result<GenerateOutcome> {
  if (typeof reply.complete !== "boolean") return bad("complete must be a boolean");
  const stopReason = optString(reply.stopReason);
  if (stopReason === null) return bad("stopReason must be a string or null");
  if (
    !isNonNegInt(reply.workUnits) ||
    !isNonNegInt(reply.seedChoices) ||
    !isNonNegInt(reply.traceSteps)
  )
    return bad("workUnits, seedChoices and traceSteps must be non-negative integers");
  const limits = mapLimits(reply.limits);
  if (!limits) return bad("limits is malformed");
  if (!Array.isArray(reply.seeds)) return bad("seeds must be a list");
  const seeds: GenerateSeed[] = [];
  for (const s of reply.seeds) {
    const mapped = mapSeed(s);
    if (!mapped) return bad("a seed is malformed");
    seeds.push(mapped);
  }
  return {
    ok: true,
    value: {
      complete: reply.complete,
      stopReason: stopReason ?? null,
      workUnits: reply.workUnits,
      seedChoices: reply.seedChoices,
      traceSteps: reply.traceSteps,
      limits,
      seeds,
    },
  };
}
