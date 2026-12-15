import {
  type CheckVerdict,
  type RoutedWord,
  type ScriptFix,
  type SpellEngine,
  type SuggestLookup,
  scriptClass,
  scriptsOfTags,
} from "@vern/engine";

/** What a finding is called in the settings (`vern.spell.severity.<category>`) and in the wording. */
export type SpellCategory =
  | "notRecognized"
  | "misspelled"
  | "wrongScript"
  | "invalidShape"
  | "incomplete";
export type SpellSeverity = "error" | "warning" | "information" | "hint" | "off";
export type SeveritySettings = Record<SpellCategory, SpellSeverity>;

export const SPELL_CATEGORIES: readonly SpellCategory[] = [
  "notRecognized",
  "misspelled",
  "wrongScript",
  "invalidShape",
  "incomplete",
];
export const SPELL_SEVERITIES: readonly SpellSeverity[] = [
  "error",
  "warning",
  "information",
  "hint",
  "off",
];
/**
 * Blue squiggles for the four that name a word (a letter the language does not use is a misspelling to a writer, so
 * `invalidShape` starts as `misspelled` does); `incomplete` (a time or work bound) stays quiet until asked for.
 */
export const DEFAULT_SEVERITY: SeveritySettings = {
  notRecognized: "information",
  misspelled: "information",
  wrongScript: "information",
  invalidShape: "information",
  incomplete: "off",
};

export interface SpellFinding {
  start: number;
  end: number;
  word: string;
  project: string;
  /** The language the word was checked in (absent: the session language). */
  lang?: string;
  /** The span's declared languages in priority order, when it declares several: the order of suggestion groups. */
  languages?: string[];
  /** `incomplete`: a bound stopped the search, so the word may still be right. */
  status: "misspelled" | "incomplete" | "wrong-script";
  /** `misspelled` says who is asking: the grammar does not recognize a word, a dictionary calls it misspelled. */
  category: SpellCategory;
  /** `fieldworks`: a person marked the wordform incorrect in FieldWorks (PanGloss #1113), so the message says so. */
  source?: "fieldworks";
  /** Only on `wrong-script`: the corrected word. */
  fix?: ScriptFix;
  /** Why a search stopped (`timed_out`, `capped`, `invalid_shape`, ...). */
  limits?: string[];
  /** Only on `invalidShape`: the letters the language does not use, when they can be told apart (see `foreignLetters`). */
  letters?: string[];
}

/** The category of a verdict, or undefined when it is not a finding (accepted, mixed, skipped, ...). */
export function categoryOf(v: CheckVerdict): SpellCategory | undefined {
  switch (v.status) {
    case "misspelled":
      // A dictionary or a person's FieldWorks mark calls the word wrong; only a grammar "does not recognize" it.
      return v.source === "dictionary" || v.source === "fieldworks"
        ? "misspelled"
        : "notRecognized";
    case "wrong-script":
      return v.fix ? "wrongScript" : undefined;
    case "incomplete":
      // `invalid_shape` (a letter outside the language's alphabet) is a misspelling to a writer; any other limit is a bound.
      return v.limits?.includes("invalid_shape") ? "invalidShape" : "incomplete";
    default:
      return undefined;
  }
}

const LETTER = /^\p{L}$/u;

/**
 * The letters of an invalid-shape word that the language does not use, in order and without repeats: those outside
 * the language's own script (`Taml` for `ta`: the x of `செல்x`). PanGloss does not name them. A language whose script
 * is not known uses the script most of the word's letters are in. A letter in the language's own script that it
 * does not use cannot be told apart from one it does, so a word wholly in the script names none and the message
 * still says the word has a letter the language does not use.
 */
export function foreignLetters(word: string, lang?: string): string[] {
  const letters = [...word].filter((c) => LETTER.test(c));
  // The language's own scripts (`ta` is Taml, `ja` is Han, Hiragana and Katakana); none when the runtime cannot say.
  const own = scriptsOfTags(lang ? [lang] : []);
  let inside: (c: string) => boolean;
  if (own.length > 0) {
    const re = new RegExp(`^[${scriptClass(own)}]$`, "u");
    inside = (c) => re.test(c);
  } else {
    const tally = new Map<string, number>();
    for (const c of letters) tally.set(scriptOf(c), (tally.get(scriptOf(c)) ?? 0) + 1);
    let home: string | undefined;
    for (const [s, n] of tally) if (!home || n > (tally.get(home) ?? 0)) home = s;
    inside = (c) => scriptOf(c) === home;
  }
  return [...new Set(letters.filter((c) => !inside(c)))];
}

/** A language's name in plain English (`ta` is Tamil); the tag itself when the runtime does not know it. */
export function languageName(tag: string | undefined): string {
  if (!tag) return "this language";
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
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
    /** The lane of the checks: `interactive` for the lines the person is looking at, else `background` (default; #437). */
    lane?: "interactive" | "background";
    /** A category set to `off` produces no finding. Default `DEFAULT_SEVERITY`. */
    severity?: SeveritySettings;
    /** The ignore list, applied after the verdict: a word it holds is not a finding. */
    ignored?: (lang: string | undefined, word: string) => boolean;
    log?: (line: string) => void;
    /** Called for a project whose PanGloss lacks `check`: it is skipped quietly, not an error. */
    onUnavailable?: (project: string) => void;
    /** Called for a project whose PanGloss answered `check`. */
    onAvailable?: (project: string) => void;
    /** Called for each occurrence PanGloss accepted, with its verdict (the language that decided is on it): the data of the language share (O30). */
    onAccepted?: (word: RoutedWord, verdict: CheckVerdict) => void;
    /** Called for each occurrence PanGloss judged not known (any finding category, whatever its severity setting); not for an ignored word: the status bar's "words not known" (#230). */
    onUnknown?: (word: RoutedWord, verdict: CheckVerdict) => void;
  } = {},
): Promise<SpellFinding[] | undefined> {
  // One check per (project, ordered language set): the span's languages in priority order (O24) go to PanGloss, so a
  // second language can decide a word; a span declaring one language sends just that one.
  const groups = new Map<
    string,
    { project: string; lang?: string; languages?: string[]; list: RoutedWord[] }
  >();
  for (const w of words) {
    const set = w.languages ?? (w.lang ? [w.lang] : undefined);
    const key = `${w.project}\0${w.lang ?? ""}\0${(set ?? []).join("\u0001")}`;
    const g = groups.get(key) ?? {
      project: w.project,
      ...(w.lang ? { lang: w.lang } : {}),
      ...(set ? { languages: set } : {}),
      list: [],
    };
    g.list.push(w);
    groups.set(key, g);
  }
  const severity = opts.severity ?? DEFAULT_SEVERITY;
  const found: SpellFinding[] = [];
  for (const { project, lang, languages, list } of groups.values()) {
    const spell = spellOf(project);
    if (!spell) continue;
    const r = await spell.verdicts(
      list.map((w) => w.text),
      opts.signal,
      languages,
      // Squiggles of what is not in view wait behind a quick fix or a hover (#437).
      opts.lane ?? "background",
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
      if (!v) continue;
      if (v.status === "accepted") opts.onAccepted?.(w, v);
      if (v.degraded)
        opts.log?.(
          `Vern spell: ${project} sent a wrong-script verdict without a usable fix (${v.degraded}); it is shown as not recognized.`,
        );
      const category = categoryOf(v);
      if (category && !opts.ignored?.(lang, w.text)) opts.onUnknown?.(w, v);
      if (!category || severity[category] === "off") continue;
      if (opts.ignored?.(lang, w.text)) continue;
      found.push({
        start: w.start,
        end: w.end,
        word: w.text,
        project,
        ...(lang ? { lang } : {}),
        ...(w.languages ? { languages: w.languages } : {}),
        status: v.status as SpellFinding["status"],
        category,
        ...(v.source === "fieldworks" ? { source: "fieldworks" as const } : {}),
        ...(v.fix ? { fix: v.fix } : {}),
        ...(v.limits ? { limits: v.limits } : {}),
        ...(category === "invalidShape" ? { letters: foreignLetters(w.text, lang) } : {}),
      });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

export interface QuickFix {
  title: string;
  /** The text that replaces the word. */
  replacement: string;
}

/** The label of slow mode on a quick fix (the screen cannot prefilter this grammar, so only edit-1 was tried). */
export const SLOW_LABEL = "slow mode: edit-1 only";

/** The label while PanGloss builds its screen in the background (#1138): edit-1 only for now, and the next ask retries. */
export const PREPARING_LABEL = "preparing suggestions: edit-1 only for now, ask again shortly";

/**
 * The quick fixes for one word: one per suggestion. None when PanGloss lacks `suggest`, found nothing or failed:
 * the lightbulb then offers nothing rather than a placeholder (spellcheck.md D4); a failure goes to `log`.
 * In slow mode every title says so.
 */
export function quickFixes(
  lookup: SuggestLookup,
  word: string,
  log?: (line: string) => void,
): QuickFix[] {
  if (lookup.kind === "error") log?.(`Vern spell: suggestions failed: ${lookup.error.message}`);
  if (lookup.kind !== "ok") return [];
  const tail = lookup.preparing ? ` (${PREPARING_LABEL})` : lookup.slow ? ` (${SLOW_LABEL})` : "";
  return lookup.outcome.suggestions
    .filter((s) => s.word !== word)
    .map((s): QuickFix => ({ title: `Change to "${s.word}"${tail}`, replacement: s.word }));
}

const SCRIPTS = [
  "Latin",
  "Cyrillic",
  "Greek",
  "Armenian",
  "Hebrew",
  "Arabic",
  "Devanagari",
  "Georgian",
  "Ethiopic",
  "Han",
] as const;

/** The script of one character by name, or "foreign" for one outside the common list. */
export function scriptOf(ch: string): string {
  for (const s of SCRIPTS) if (new RegExp(`^\\p{Script=${s}}$`, "u").test(ch)) return s;
  return "foreign";
}

/** The fix of a `wrong-script` finding as a quick fix: the whole corrected word. */
export function scriptQuickFix(f: SpellFinding): QuickFix | undefined {
  if (!f.fix) return undefined;
  return {
    title: `Change to "${f.fix.word}" (${scriptPhrase(f.fix)})`,
    replacement: f.fix.word,
  };
}

function scriptPhrase(fix: ScriptFix): string {
  return fix.changes
    .map((c) => `${scriptOf(c.from)} ${c.from} to ${scriptOf(c.to)} ${c.to}`)
    .join(", ");
}

/** The diagnostic text for a finding; it suggests and never accuses. */
export function messageOf(f: SpellFinding): string {
  switch (f.category) {
    case "notRecognized":
      return `"${f.word}" is not recognized by the grammar.`;
    case "misspelled":
      return f.source === "fieldworks"
        ? `"${f.word}" is marked incorrect in FieldWorks.`
        : `"${f.word}" is misspelled.`;
    case "wrongScript": {
      const c = f.fix?.changes[0];
      const home = c ? scriptOf(c.to) : "the language's";
      const what = c ? `${scriptOf(c.from)} ${c.from}` : "a letter from another script";
      const n = (f.fix?.changes.length ?? 0) > 1 ? ` (${f.fix?.changes.length} letters)` : "";
      return `"${f.word}": ${what} in a ${home} word${n}.`;
    }
    case "invalidShape": {
      const named = f.letters?.length ? `: ${f.letters.join(", ")}` : "";
      return `"${f.word}" has a letter ${languageName(f.lang)} does not use${named}.`;
    }
    case "incomplete": {
      const why = f.limits?.length ? ` (${f.limits.join(", ")})` : "";
      return `The grammar could not decide "${f.word}"${why}.`;
    }
  }
}
