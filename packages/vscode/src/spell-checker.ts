import {
  type CheckVerdict,
  type RoutedWord,
  type ScriptChange,
  type ScriptFix,
  type SpellEngine,
  type SuggestLookup,
  utf16Range,
} from "@vern/engine";
import { signNoun } from "@vern/ui/host";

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
  /**
   * The letters PanGloss named inside the word, as document offsets (`start` and `end` in UTF-16 units): a `wrong-script`
   * word's look-alike letters (its `fix`), and a rejected word's `foreignLetters`. Drawn over the word in the editor
   * and named in the message. Empty or absent when PanGloss named none.
   */
  marks?: LetterMark[];
}

/** One letter PanGloss named inside a word, placed in the document. `script` is the ISO 15924 code. */
export interface LetterMark {
  start: number;
  end: number;
  letter: string;
  script: string;
  /** The file's text there is longer than the letter: it may be saved as a code (#685). */
  coded?: true;
}

/**
 * Places PanGloss's code-point positions (`at`, counting the word as sent) in the document. A letter that is not where
 * PanGloss says it is (a reply that does not fit the word) is left out rather than drawn on other letters. `units`
 * (`RawWord.units`) places the letters of a word whose file text is longer than the word.
 */
export function marksOf(
  word: string,
  start: number,
  v: CheckVerdict,
  units?: RoutedWord["units"],
): LetterMark[] {
  const named: { at: number; letter: string; script: string }[] = [
    ...(v.fix?.changes ?? []).map((c) => ({ at: c.at, letter: c.from, script: c.fromScript })),
    ...(v.foreignLetters ?? []),
  ];
  const out: LetterMark[] = [];
  for (const n of named) {
    const r = utf16Range(word, n.at, n.letter);
    if (!r) continue;
    const from = units?.[r.start]?.[0] ?? r.start;
    const to = units?.[r.end - 1]?.[1] ?? r.end;
    out.push({
      start: start + from,
      end: start + to,
      letter: n.letter,
      script: n.script,
      ...(to - from !== n.letter.length ? { coded: true as const } : {}),
    });
  }
  return out.sort((a, b) => a.start - b.start);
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
    case "ignored":
    case "other-script":
      // A word on a person's word list, or in another script than the language's: no squiggle either way.
      return undefined;
    default:
      return undefined;
  }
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
 * Converts one non-accepted verdict into a raw `SpellFinding` (before `severity` filtering).
 * Returns `undefined` when the verdict is not a finding (`accepted`, `skipped`, `mixed`, `unknown-language`, etc.).
 */
export function verdictToRawFinding(
  w: RoutedWord,
  v: CheckVerdict,
  log?: (line: string) => void,
): SpellFinding | undefined {
  if (v.degraded)
    log?.(
      `Vern spell: ${w.project} sent a wrong-script verdict without a usable fix (${v.degraded}); it is shown as not recognized.`,
    );
  const category = categoryOf(v);
  if (!category) return undefined;
  const marks = marksOf(w.text, w.start, v, w.units);
  return {
    start: w.start,
    end: w.end,
    word: w.text,
    project: w.project,
    ...(w.lang ? { lang: w.lang } : {}),
    ...(w.languages ? { languages: w.languages } : {}),
    status: v.status as SpellFinding["status"],
    category,
    ...(v.source === "fieldworks" ? { source: "fieldworks" as const } : {}),
    ...(v.fix ? { fix: v.fix } : {}),
    ...(v.limits ? { limits: v.limits } : {}),
    ...(marks.length > 0 ? { marks } : {}),
  };
}

/** Shifts a `SpellFinding` and its `marks` by `delta` without mutating the original object. */
export function shiftFinding(f: SpellFinding, delta: number): SpellFinding {
  if (delta === 0) return f;
  return {
    ...f,
    start: f.start + delta,
    end: f.end + delta,
    ...(f.marks
      ? { marks: f.marks.map((m) => ({ ...m, start: m.start + delta, end: m.end + delta })) }
      : {}),
  };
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
    log?: (line: string) => void;
    /** Called for a project whose PanGloss lacks `check`: it is skipped quietly, not an error. */
    onUnavailable?: (project: string) => void;
    /** Called for a project whose PanGloss answered `check`. */
    onAvailable?: (project: string) => void;
    /** Called for each occurrence PanGloss accepted, with its verdict (the language that decided is on it): the data of the language share (O30). */
    onAccepted?: (word: RoutedWord, verdict: CheckVerdict) => void;
    /** Called for each occurrence PanGloss judged not known (any finding category, whatever its severity setting); not for an `ignored` word: the status bar's "words not known" (#230). */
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
  for (const { project, languages, list } of groups.values()) {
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
      const raw = verdictToRawFinding(w, v, opts.log);
      if (!raw) continue;
      opts.onUnknown?.(w, v);
      if (severity[raw.category] === "off") continue;
      found.push(raw);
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
    .map(
      (s): QuickFix => ({
        title: `Change to "${s.word}"${s.kind === "script" && s.changes ? ` (${scriptPhrase(s.changes)})` : ""}${tail}`,
        replacement: s.word,
      }),
    );
}

const scriptNames = new Map<string, string>();
let displayNames: Intl.DisplayNames | undefined | null;

/**
 * A script's name in plain English from its ISO 15924 code (`Cyrl` is Cyrillic); the code itself when the runtime does not
 * know it. Remembered per code: the Problems text of a large document asks for thousands, and building the formatter
 * costs far more than a lookup.
 */
export function scriptName(code: string): string {
  const known = scriptNames.get(code);
  if (known !== undefined) return known;
  if (displayNames === undefined) {
    try {
      displayNames = new Intl.DisplayNames(["en"], { type: "script" });
    } catch {
      displayNames = null;
    }
  }
  let name = code;
  try {
    name = displayNames?.of(code) ?? code;
  } catch {
    // a code the runtime refuses is shown as it is
  }
  scriptNames.set(code, name);
  return name;
}

/** The fix of a `wrong-script` finding as a quick fix: the whole corrected word. */
export function scriptQuickFix(f: SpellFinding): QuickFix | undefined {
  if (!f.fix) return undefined;
  return {
    title: `Change to "${f.fix.word}" (${scriptPhrase(f.fix.changes)})`,
    replacement: f.fix.word,
  };
}

function scriptPhrase(changes: readonly ScriptChange[]): string {
  return changes
    .map((c) => `${scriptName(c.fromScript)} ${c.from} to ${scriptName(c.toScript)} ${c.to}`)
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
      const home = c ? scriptName(c.toScript) : "the language's";
      const what = c ? `${scriptName(c.fromScript)} ${c.from}` : "a letter from another script";
      const n = (f.fix?.changes.length ?? 0) > 1 ? ` (${f.fix?.changes.length} letters)` : "";
      return `"${f.word}": ${what} in a ${home} word${n}.`;
    }
    case "invalidShape": {
      const letters = [
        ...new Set((f.marks ?? []).map((m) => `${m.letter} (${scriptName(m.script)})`)),
      ];
      const named = letters.length ? `: ${letters.join(", ")}` : "";
      return `"${f.word}" has a ${signNoun(f.word)} ${languageName(f.lang)} does not use${named}.`;
    }
    case "incomplete": {
      const why = f.limits?.length ? ` (${f.limits.join(", ")})` : "";
      return `The grammar could not decide "${f.word}"${why}.`;
    }
  }
}
