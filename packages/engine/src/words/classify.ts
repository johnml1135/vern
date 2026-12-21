import type { ClassifyBucket, ClassifyResult } from "../types.ts";
import type { WordClass } from "./word-filter.ts";

/**
 * Which Words view group a PanGloss `classify` bucket is shown in. PanGloss decides the bucket; this only groups twelve
 * of them into the five the view has.
 *
 * - `accepted`, `ignored`: as PanGloss says.
 * - `other-script`, `other-language`: another language, not a misspelling of this one.
 * - `unknown`, `likely-typo`, `out-of-inventory`: the grammar rejected it and nothing excuses it.
 * - `non-word`, `encoding-defect`, `wrong-script`, `mixed-script`, `incomplete`: PanGloss did not settle it as a
 *   word of this language, so it is neither accused as unknown nor cleared.
 */
export function classOfBucket(bucket: ClassifyBucket): WordClass {
  switch (bucket) {
    case "accepted":
      return "accepted";
    case "ignored":
      return "ignored";
    case "other-script":
    case "other-language":
      return "other-language";
    case "unknown":
    case "likely-typo":
    case "out-of-inventory":
      return "unknown";
    case "non-word":
    case "encoding-defect":
    case "wrong-script":
    case "mixed-script":
    case "incomplete":
      return "undecided";
  }
}

/**
 * What the Words view keeps of one `classify` result: the group a word is shown in, and PanGloss's own bucket, rule,
 * language and evidence, passed on unread so the view can say why. Vern never re-derives any of them.
 */
export interface WordVerdict {
  class: WordClass;
  bucket: ClassifyBucket;
  futureBucket?: string;
  ruleId?: string;
  language?: string;
  evidence?: Record<string, unknown>;
  normalized?: { text: string; appliedEquivalences?: string[] };
}

export function verdictOf(r: ClassifyResult): WordVerdict {
  return {
    class: classOfBucket(r.bucket),
    bucket: r.bucket,
    ...(r.futureBucket ? { futureBucket: r.futureBucket } : {}),
    ...(r.ruleId ? { ruleId: r.ruleId } : {}),
    ...(r.language ? { language: r.language } : {}),
    ...(r.evidence ? { evidence: r.evidence } : {}),
    ...(r.normalized ? { normalized: r.normalized } : {}),
  };
}
