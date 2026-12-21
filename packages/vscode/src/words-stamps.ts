import type { Result, WordVerdict } from "@vern/engine";

/** One chunk of classes with the `inputsStamp` PanGloss read them under (absent on an older binary). */
export interface StampedClasses {
  classes: Map<string, WordVerdict>;
  inputsStamp?: string | undefined;
}

/**
 * Wraps the Words view's `classify` so classes never outlive the PanGloss inputs they were read under. PanGloss's
 * `inputsStamp` moves with its word lists, text policy, dictionaries and lexicon. The last stamp of each project is kept
 * here, not per run: a stamp that differs from it, in the middle of a run or at the first chunk of a later one, means
 * the classes the controller already holds are stale, so `restart` (drop them all and read again) runs once the
 * answer is returned. `forget` adopts the next stamp without a restart, for a change that cannot alter other words
 * (one word added to an ignore list).
 */
export function guardClassify(
  inner: (
    project: string | undefined,
    words: string[],
    signal: AbortSignal,
  ) => Promise<Result<StampedClasses>>,
  restart: () => void,
): {
  classify(
    project: string | undefined,
    words: string[],
    signal: AbortSignal,
  ): Promise<Result<Map<string, WordVerdict>>>;
  forget(): void;
} {
  const seen = new Map<string, string>();
  return {
    forget: () => seen.clear(),
    async classify(project, words, signal) {
      const r = await inner(project, words, signal);
      if (!r.ok) return r;
      const stamp = r.value.inputsStamp;
      if (project !== undefined && stamp !== undefined) {
        const before = seen.get(project);
        seen.set(project, stamp);
        if (before !== undefined && before !== stamp) queueMicrotask(restart);
      }
      return { ok: true, value: r.value.classes };
    },
  };
}
