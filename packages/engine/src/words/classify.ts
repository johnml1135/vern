import type { CheckVerdict, Result } from "../types.ts";
import { classifyWord, outsideScript, type WordClass } from "./word-filter.ts";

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
  /** Unicode script names of the language's writing systems (`scriptsOfTags`). */
  scripts: readonly string[];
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
  // The prescreen (#282): a word wholly in another script is "other language" whatever the grammar says of it, so
  // PanGloss is not asked. It stays in the result, so it still shows in its group with its counts.
  const outside = new Map(words.map((w) => [w, outsideScript(w, deps.scripts)]));
  const asked = words.filter((w) => !ignored(w) && !outside.get(w));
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
        outsideScript: outside.get(w) ?? false,
        ignored: ignored(w),
      }),
    );
  }
  return { ok: true, value: out };
}
