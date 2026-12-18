import type { CheckVerdict, Result } from "../types.ts";
import { classifyWord, hasLetter, type WordClass } from "./word-filter.ts";

/** Another language that may claim a word this language's grammar rejected: its grammar or a dictionary. */
export interface Acceptor {
  /** Names it in output. */
  label: string;
  /** The words it accepts; an error stops the run. */
  accepts(words: readonly string[], signal?: AbortSignal): Promise<Result<ReadonlySet<string>>>;
}

export interface ClassifyDeps {
  /** `check` under this language's grammar (distinct words, batched by the spell engine). */
  verdicts(words: string[], signal?: AbortSignal): Promise<Result<Map<string, CheckVerdict>>>;
  acceptors: readonly Acceptor[];
  ignored: ReadonlySet<string>;
}

/**
 * Classifies the words of one language whose spans route to its own grammar. Words that no grammar covers
 * (`routing` other than `own`) are not asked; `classifyGroup` is for the own ones. Only rejected words go
 * to the other languages, so the cost of "is it another language" is the rejected set, not the workspace.
 */
export async function classifyOwnWords(
  words: readonly string[],
  deps: ClassifyDeps,
  signal?: AbortSignal,
): Promise<Result<Map<string, WordClass>>> {
  const out = new Map<string, WordClass>();
  const ignored = (w: string) => deps.ignored.has(w.normalize("NFC"));
  // A word wholly in another script is PanGloss's to say (`check` answers `other-script`, which reads as "other
  // language"; a whole-word look-alike answers `wrong-script`), so it is asked like any other (#448, PanGloss#1348).
  // A word with no letter (digits, punctuation) is never `other-script`, so it is not asked; it stays undecided.
  const asked = words.filter((w) => !ignored(w) && hasLetter(w));
  const v = await deps.verdicts(asked, signal);
  if (!v.ok) return v;
  const rejected = asked.filter((w) => {
    const s = v.value.get(w)?.status;
    return s === "misspelled";
  });
  const claimed = new Set<string>();
  for (const a of deps.acceptors) {
    const open = rejected.filter((w) => !claimed.has(w));
    if (open.length === 0) break;
    if (signal?.aborted)
      return { ok: false, error: { code: "cancelled", message: "word check cancelled" } };
    const r = await a.accepts(open, signal);
    if (!r.ok) return r;
    for (const w of r.value) claimed.add(w);
  }
  for (const w of words) {
    out.set(
      w,
      classifyWord({
        word: w,
        count: 0,
        routing: "own",
        ...(ignored(w) ? {} : { status: v.value.get(w)?.status ?? "skipped" }),
        acceptedElsewhere: claimed.has(w),
        ignored: ignored(w),
      }),
    );
  }
  return { ok: true, value: out };
}
