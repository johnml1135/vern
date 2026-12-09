import type { RoutedWord, SpellEngine, SuggestLookup } from "@vern/engine";

/** The user setting for an `incomplete` word: a hint (faint dots) or nothing. */
export type IncompleteSeverity = "hint" | "off";

export interface SpellFinding {
  start: number;
  end: number;
  word: string;
  project: string;
  /** The language the word was checked in (absent: the session language). */
  lang?: string;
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
    /** Called for a project whose PanGloss answered `check`. */
    onAvailable?: (project: string) => void;
  } = {},
): Promise<SpellFinding[] | undefined> {
  // One check per (project, language): a project with several vernacular tags checks each span in its own.
  const groups = new Map<string, { project: string; lang?: string; list: RoutedWord[] }>();
  for (const w of words) {
    const key = `${w.project}\0${w.lang ?? ""}`;
    const g = groups.get(key) ?? {
      project: w.project,
      ...(w.lang ? { lang: w.lang } : {}),
      list: [],
    };
    g.list.push(w);
    groups.set(key, g);
  }
  const found: SpellFinding[] = [];
  for (const { project, lang, list } of groups.values()) {
    const spell = spellOf(project);
    if (!spell) continue;
    const r = await spell.verdicts(
      list.map((w) => w.text),
      opts.signal,
      lang ? [lang] : undefined,
    );
    if (!r.ok) {
      // Decided only by a loaded server's answer: the engine loads on this first request.
      if (r.error.code === "unsupported_op") {
        opts.onUnavailable?.(project);
        continue;
      }
      if (r.error.code === "cancelled" || opts.signal?.aborted) return undefined;
      opts.log?.(`Vern spell: ${r.error.message}`);
      continue;
    }
    opts.onAvailable?.(project);
    for (const w of list) {
      const v = r.value.get(w.text);
      if (v?.status === "misspelled" || (v?.status === "incomplete" && opts.incomplete !== "off")) {
        found.push({
          start: w.start,
          end: w.end,
          word: w.text,
          project,
          ...(lang ? { lang } : {}),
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
  /** The text that replaces the word. */
  replacement: string;
}

/**
 * The quick fixes for one word: one per suggestion. None when PanGloss lacks `suggest`, found nothing or failed:
 * the lightbulb then offers nothing rather than a placeholder (spellcheck.md D4); a failure goes to `log`.
 */
export function quickFixes(
  lookup: SuggestLookup,
  word: string,
  log?: (line: string) => void,
): QuickFix[] {
  if (lookup.kind === "error") log?.(`Vern spell: suggestions failed: ${lookup.error.message}`);
  if (lookup.kind !== "ok") return [];
  return lookup.outcome.suggestions
    .filter((s) => s.word !== word)
    .map((s): QuickFix => ({ title: `Change to "${s.word}"`, replacement: s.word }));
}

/** The diagnostic text for a finding. */
export function messageOf(f: SpellFinding): string {
  if (f.status === "misspelled") return `"${f.word}" is not a word the grammar accepts.`;
  const why = f.limits?.length ? ` (${f.limits.join(", ")})` : "";
  return `The grammar could not decide "${f.word}"${why}.`;
}
