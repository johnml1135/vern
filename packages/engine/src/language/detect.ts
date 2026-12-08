import type { ResolvedLanguages } from "./resolve.ts";

export type Detection =
  | { readonly kind: "undetected" }
  | { readonly kind: "detected"; readonly language: string };

/**
 * Sentence-level detection seam (PanGloss #916). It only chooses among the declared candidates
 * (most accepted words wins, trigram breaks ties, O25). vern ships no detector.
 */
export interface SentenceDetector {
  detect(sentence: string, candidates: readonly string[]): Detection | Promise<Detection>;
}

/** The default: never detects anything. */
export const noDetector: SentenceDetector = {
  detect: () => ({ kind: "undetected" }),
};

/**
 * Applies a detection to a span's resolved set. The detected language moves to the front for that
 * sentence (O25); explicit markup beats detection, and a language outside the declared set is ignored.
 */
export function applyDetection(
  resolved: ResolvedLanguages,
  detection: Detection,
): ResolvedLanguages {
  if (resolved.source === "markup" || detection.kind !== "detected") return resolved;
  if (!resolved.languages.includes(detection.language)) return resolved;
  return {
    languages: [detection.language, ...resolved.languages.filter((l) => l !== detection.language)],
    source: resolved.source,
  };
}

/** Resolves one sentence: declared set, then detection among it. */
export async function resolveSentenceLanguages(
  resolved: ResolvedLanguages,
  sentence: string,
  detector: SentenceDetector = noDetector,
): Promise<ResolvedLanguages> {
  if (resolved.source === "markup") return resolved;
  return applyDetection(resolved, await detector.detect(sentence, resolved.languages));
}
