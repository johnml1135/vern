import type { ClassifyBucket } from "../types.ts";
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
