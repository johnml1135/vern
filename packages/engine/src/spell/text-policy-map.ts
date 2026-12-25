import type { ServeResult } from "../serve-client.ts";
import {
  type EffectiveTextPolicy,
  type EngineError,
  NON_WORD_RULE_KEYS,
  type NonWordRules,
  type NonWordRulesProvenance,
  type PolicyOrigin,
  type Result,
  type TextPolicyOutcome,
  type TextPolicyProvenance,
} from "../types.ts";

const bad = (message: string): { ok: false; error: EngineError } => ({
  ok: false,
  error: { code: "bad_reply", message: `textPolicy: ${message}` },
});

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const ORIGINS: readonly string[] = ["default", "pgpack", "workspace", "request"];
const isOrigin = (v: unknown): v is PolicyOrigin => typeof v === "string" && ORIGINS.includes(v);

/** Every value of an object is a known origin (`undefined` when one is not). */
function origins(v: unknown): Record<string, PolicyOrigin> | undefined {
  if (!isObject(v)) return undefined;
  const out: Record<string, PolicyOrigin> = {};
  for (const [k, o] of Object.entries(v)) {
    if (!isOrigin(o)) return undefined;
    out[k] = o;
  }
  return out;
}

const stringList = (v: unknown): string[] | undefined | null =>
  v === undefined
    ? undefined
    : Array.isArray(v) && v.every((s) => typeof s === "string")
      ? v
      : null;

/**
 * The typed answer of serve op `textPolicy` (PanGloss #1460, v0.48.0). A reply missing a member Vern reads, or with a
 * wrong one, fails whole. The parts of the policy Vern only displays (`normalization`, `pack`) are kept as sent.
 */
export function mapTextPolicy(reply: ServeResult): Result<TextPolicyOutcome> {
  const {
    changed,
    documentChanged,
    patchedDocument,
    removed,
    hasPgpackBaseline,
    hasWorkspaceOverride,
    inputsStamp,
    sourceSha256,
  } = reply;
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
  if (removed !== undefined && removed !== null && typeof removed !== "boolean")
    return bad("removed must be a boolean");
  if (typeof hasPgpackBaseline !== "boolean") return bad("hasPgpackBaseline must be a boolean");
  if (typeof hasWorkspaceOverride !== "boolean")
    return bad("hasWorkspaceOverride must be a boolean");
  if (typeof inputsStamp !== "string") return bad("inputsStamp must be a string");
  if (typeof sourceSha256 !== "string") return bad("sourceSha256 must be a string");
  const { policy, provenance } = reply;
  if (!isObject(policy)) return bad("policy must be an object");
  if (!isObject(provenance)) return bad("provenance must be an object");
  if (typeof policy.format !== "string") return bad("policy.format must be a string");
  const rules = policy.nonWordRules;
  if (!isObject(rules)) return bad("policy.nonWordRules must be an object");
  const nonWordRules: Record<string, boolean | number> = {};
  for (const key of NON_WORD_RULE_KEYS) {
    const v = rules[key];
    if (typeof v !== "boolean") return bad(`policy.nonWordRules.${key} must be a boolean`);
    nonWordRules[key] = v;
  }
  const min = rules.allCapsMinLen;
  if (typeof min !== "number" || !Number.isInteger(min) || min < 0)
    return bad("policy.nonWordRules.allCapsMinLen must be a count");
  nonWordRules.allCapsMinLen = min;
  if (!isObject(policy.normalization)) return bad("policy.normalization must be an object");
  if (!isObject(policy.pack)) return bad("policy.pack must be an object");
  const contact = isObject(policy.contactLanguages) ? policy.contactLanguages : {};
  const segmentation = isObject(policy.segmentation) ? policy.segmentation : {};
  const ordered = stringList(contact.ordered);
  const joiners = stringList(segmentation.joiners);
  const edge = stringList(segmentation.strippableEdgeChars);
  if (ordered === null || joiners === null || edge === null)
    return bad("a list in policy must hold strings");

  const ruleOrigins = origins(provenance.nonWordRules);
  if (!ruleOrigins) return bad("provenance.nonWordRules must map each rule to an origin");
  for (const key of [...NON_WORD_RULE_KEYS, "allCapsMinLen"] as const)
    if (ruleOrigins[key] === undefined) return bad(`provenance.nonWordRules.${key} is missing`);
  if (!isOrigin(provenance.language)) return bad("provenance.language must be an origin");
  const rest: Record<string, Record<string, PolicyOrigin>> = {};
  for (const part of ["contactLanguages", "normalization", "pack", "segmentation"] as const) {
    const o = origins(provenance[part]);
    if (!o) return bad(`provenance.${part} must map each key to an origin`);
    rest[part] = o;
  }

  const outPolicy: EffectiveTextPolicy = {
    format: policy.format,
    ...(typeof policy.language === "string" ? { language: policy.language } : {}),
    contactLanguages: ordered ? { ordered } : {},
    nonWordRules: nonWordRules as unknown as NonWordRules,
    normalization: policy.normalization,
    pack: policy.pack as EffectiveTextPolicy["pack"],
    segmentation: {
      ...(joiners ? { joiners } : {}),
      ...(edge ? { strippableEdgeChars: edge } : {}),
    },
  };
  const outProvenance: TextPolicyProvenance = {
    language: provenance.language,
    nonWordRules: ruleOrigins as NonWordRulesProvenance,
    contactLanguages: rest.contactLanguages ?? {},
    normalization: rest.normalization ?? {},
    pack: rest.pack ?? {},
    segmentation: rest.segmentation ?? {},
  };
  return {
    ok: true,
    value: {
      changed,
      ...(typeof documentChanged === "boolean" ? { documentChanged } : {}),
      ...(typeof patchedDocument === "string" ? { patchedDocument } : {}),
      ...(typeof removed === "boolean" ? { removed } : {}),
      hasPgpackBaseline,
      hasWorkspaceOverride,
      inputsStamp,
      sourceSha256,
      policy: outPolicy,
      provenance: outProvenance,
    },
  };
}
