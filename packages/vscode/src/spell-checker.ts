import type { RoutedWord, SpellEngine, SuggestLookup } from "@vern/engine";

/** The user setting for an `incomplete` word: a hint (faint dots) or nothing. */
export type IncompleteSeverity = "hint" | "off";

export interface SpellFinding {
  start: number;
  end: number;
  word: string;
  project: string;
  /** `incomplete`: a bound stopped the search, so the word may still be right. */
  status: "misspelled" | "incomplete";
  /** Why a search stopped (`timed_out`, `capped`, `invalid_shape`, ...). */
  limits?: string[];
}

/**
 * The words of a document that PanGloss does not accept, in text order. One batched check per project over its
 * distinct words. A cancelled run (`signal`) returns undefined and a project whose engine is not available is skipped.
 */
export async function findMisspellings(
  words: readonly RoutedWord[],
  spellOf: (project: string) => SpellEngine | undefined,
  opts: {
    signal?: AbortSignal;
    incomplete?: IncompleteSeverity;
    log?: (line: string) => void;
    /** Called for a project whose PanGloss lacks `check`: it is skipped quietly, not an error. */
    onUnavailable?: (project: string) => void;
  } = {},
): Promise<SpellFinding[] | undefined> {
  const byProject = new Map<string, RoutedWord[]>();
  for (const w of words) byProject.set(w.project, [...(byProject.get(w.project) ?? []), w]);
  const found: SpellFinding[] = [];
  for (const [project, list] of byProject) {
    const spell = spellOf(project);
    if (!spell) continue;
    if (!spell.checkAvailable) {
      opts.onUnavailable?.(project);
      continue;
    }
    const r = await spell.verdicts(
      list.map((w) => w.text),
      opts.signal,
    );
    if (!r.ok) {
      if (r.error.code === "cancelled" || opts.signal?.aborted) return undefined;
      opts.log?.(`Vern spell: ${r.error.message}`);
      continue;
    }
    for (const w of list) {
      const v = r.value.get(w.text);
      if (v?.status === "misspelled" || (v?.status === "incomplete" && opts.incomplete !== "off")) {
        found.push({
          start: w.start,
          end: w.end,
          word: w.text,
          project,
          status: v.status,
          ...(v.limits ? { limits: v.limits } : {}),
        });
      }
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

export interface QuickFix {
  title: string;
  /** The text that replaces the word; absent on an informational entry. */
  replacement?: string;
  /** Set on an entry that cannot be applied, with the reason shown to the user. */
  disabled?: string;
}

export const NO_SUGGEST = "No suggestions available (PanGloss lacks suggest)";

/** The quick fixes for one word: one per suggestion, or a single disabled entry that says why there are none. */
export function quickFixes(lookup: SuggestLookup, word: string): QuickFix[] {
  if (lookup.kind === "unavailable") return [{ title: NO_SUGGEST, disabled: NO_SUGGEST }];
  if (lookup.kind === "error") {
    const why = `Suggestions failed: ${lookup.error.message}`;
    return [{ title: why, disabled: why }];
  }
  const { outcome } = lookup;
  const fixes = outcome.suggestions
    .filter((s) => s.word !== word)
    .map((s): QuickFix => ({ title: `Change to "${s.word}"`, replacement: s.word }));
  if (fixes.length > 0) return fixes;
  const why =
    outcome.status === "accepted" ? "This word is accepted" : "No suggestions found for this word";
  return [{ title: why, disabled: why }];
}

/** The diagnostic text for a finding. */
export function messageOf(f: SpellFinding): string {
  if (f.status === "misspelled") return `"${f.word}" is not a word the grammar accepts.`;
  const why = f.limits?.length ? ` (${f.limits.join(", ")})` : "";
  return `The grammar could not decide "${f.word}"${why}.`;
}
