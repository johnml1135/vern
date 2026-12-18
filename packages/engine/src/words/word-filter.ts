import type { CheckStatus, Result } from "../types.ts";

/**
 * Where a wordform stands for one language. `undecided`: PanGloss did not settle it (`incomplete`, `skipped`,
 * `unknown-language`, `mixed`, `wrong-script`), so it is neither accused as unknown nor cleared. A grammar's `ignored`
 * status is `ignored`; its `other-script` status is `other-language`.
 */
export type WordClass = "unknown" | "accepted" | "other-language" | "ignored" | "undecided";

/** What is known about one wordform of one language, gathered by the host. */
export interface WordFacts {
  /** The wordform, as written. */
  word: string;
  /** Tokens in the workspace. */
  count: number;
  /**
   * Where its spans route: `own` (this language's grammar), `elsewhere` (another project's grammar or a
   * dictionary-only language) or `unrouted` (no grammar covers the span's language).
   */
  routing: "own" | "elsewhere" | "unrouted";
  /** The verdict of this language's grammar (`check`); absent when it was not asked. */
  status?: CheckStatus;
  /** Another loaded language accepts it: its grammar, or its Hunspell dictionary. */
  acceptedElsewhere: boolean;
  /**
   * On the language's word lists, read by the host: only for a span no grammar covers (`unrouted`), which PanGloss
   * cannot answer for. A grammar's own words answer `ignored` through `status`.
   */
  ignored?: boolean;
}

/**
 * The one reading of the facts, in this order: ignored; a span routed away; accepted by this grammar; a word
 * wholly in another script (the grammar's `other-script`, PanGloss#1348); a rejected word that another language
 * accepts; a rejected word (`misspelled`) is unknown; anything else is undecided (a whole-word look-alike,
 * `wrong-script`, included).
 */
export function classifyWord(f: WordFacts): WordClass {
  if (f.ignored) return "ignored";
  if (f.routing !== "own") return "other-language";
  if (f.status === "accepted") return "accepted";
  if (f.status === "ignored") return "ignored";
  if (f.status === "other-script") return "other-language";
  if (f.status === "misspelled") return f.acceptedElsewhere ? "other-language" : "unknown";
  return "undecided";
}

/**
 * ISO 15924 codes that name no single Unicode Script (`\p{Script=Hans}` throws), and the Unicode Script names
 * they stand for. Every other four-letter code is passed through and kept only if the runtime accepts it.
 */
const COMPOSITE_SCRIPTS: Readonly<Record<string, readonly string[]>> = {
  Hans: ["Han"],
  Hant: ["Han"],
  Hanb: ["Han", "Bopomofo"],
  Jpan: ["Han", "Hiragana", "Katakana"],
  Hrkt: ["Hiragana", "Katakana"],
  Kore: ["Hangul", "Han"],
};

const valid = new Map<string, boolean>();
function isUnicodeScript(name: string): boolean {
  let ok = valid.get(name);
  if (ok === undefined) {
    try {
      new RegExp(`\\p{Script=${name}}`, "u");
      ok = true;
    } catch {
      ok = false;
    }
    valid.set(name, ok);
  }
  return ok;
}

/**
 * The Unicode Script names an ISO 15924 code stands for (`Jpan` is Han, Hiragana and Katakana), the one place that
 * knows which codes are not Unicode scripts. Never throws; a code the runtime does not know gives none.
 */
export function unicodeScriptNames(iso: string): string[] {
  return (COMPOSITE_SCRIPTS[iso] ?? [iso]).filter(isUnicodeScript);
}

/** The body of a regular-expression class (`\p{Script=Han}\p{Script=Hiragana}`, for `u`) matching letters of `names`. */
export function scriptClass(names: readonly string[]): string {
  return names
    .filter(isUnicodeScript)
    .map((n) => `\\p{Script=${n}}`)
    .join("");
}

/** Unicode script names of a BCP 47 tag: its script subtag, else the likely one (`swh` is Latn). Empty when unknowable. */
export function scriptsOfTags(tags: readonly string[]): string[] {
  const out = new Set<string>();
  for (const tag of tags) {
    try {
      const script = new Intl.Locale(tag).maximize().script;
      if (script) for (const name of unicodeScriptNames(script)) out.add(name);
    } catch {
      // An invalid tag has no script; the word is then never outside it.
    }
  }
  return [...out];
}

const LETTER = /\p{L}/u;
const SCRIPT_CACHE = new Map<string, RegExp>();

/**
 * True when the word has a letter. A word of digits, punctuation, underscores or marks only is never `other-script`
 * to PanGloss (it keeps its own status), so it is not sent to `check` at all.
 */
export function hasLetter(word: string): boolean {
  return LETTER.test(word);
}

/** One test per word: is any letter of it in `scripts`? (`v` flag: letters intersected with the scripts' class.) */
function letterIn(scripts: readonly string[]): RegExp {
  const key = scripts.join(",");
  let re = SCRIPT_CACHE.get(key);
  if (!re) {
    re = new RegExp(`[\\p{L}&&[${scriptClass(scripts)}]]`, "v");
    SCRIPT_CACHE.set(key, re);
  }
  return re;
}

/**
 * True when the word has letters and none of them is in one of `scripts`. A word that mixes scripts is
 * not outside (it is a look-alike case, `wrong-script`, which PanGloss reports); no scripts means no
 * answer, so false. Marks, digits and ZWJ are not letters and decide nothing.
 */
export function outsideScript(word: string, scripts: readonly string[]): boolean {
  if (scripts.length === 0 || !LETTER.test(word)) return false;
  return !letterIn(scripts).test(word);
}

/**
 * The cheap test before PanGloss: true when the word has a letter and, if the project's `scripts` are known,
 * at least one letter in them. A word with no letters (digits, punctuation, underscores) and a word wholly in
 * another script (English, code identifiers, JSON keys in a Tamil project) is not worth a screen. A word mixing
 * scripts stays: it is a look-alike case (`wrong-script`) that PanGloss reports. Unknown scripts (an empty
 * list) keep every word with a letter, and still drop every word without one.
 */
export function passesPrescreen(word: string, scripts: readonly string[]): boolean {
  return LETTER.test(word) && !outsideScript(word, scripts);
}

/**
 * The words that pass `passesPrescreen`, in order, and how many it removed. Callers today: morpheme search
 * (`searchWorkspaceStream`, through `findWordformsIn`'s `prescreenScripts`, since `screen` and `parse` do not
 * answer `other-script`) and the spell check of dictionary-only spans (a dictionary never does). Grammar-backed
 * spell check and the Words view leave the script test to PanGloss's `check`. Note that a word with no letter at
 * all (digits, punctuation) is removed even when no scripts are known; only the script test is skipped then.
 */
export function prescreen(
  words: Iterable<string>,
  scripts: readonly string[],
): { kept: string[]; removed: number } {
  const kept: string[] = [];
  let removed = 0;
  for (const w of words) {
    if (passesPrescreen(w, scripts)) kept.push(w);
    else removed++;
  }
  return { kept, removed };
}

export interface WordPattern {
  /** A JavaScript regular expression source, matched with the `u` flag over the NFC word. */
  pattern: string;
  caseInsensitive?: boolean;
}

/** The compiled test, or the error text of a bad pattern: never a throw. */
export function compileWordPattern(p: WordPattern | undefined): Result<(word: string) => boolean> {
  if (!p || p.pattern === "") return { ok: true, value: () => true };
  let re: RegExp;
  try {
    re = new RegExp(p.pattern, p.caseInsensitive ? "iu" : "u");
  } catch (e) {
    return {
      ok: false,
      error: { code: "bad_pattern", message: e instanceof Error ? e.message : String(e) },
    };
  }
  // No g or y flag, so `test` keeps no state between words.
  return { ok: true, value: (word) => re.test(word.normalize("NFC")) };
}

export interface FilteredWords {
  /** Words kept, in input order. */
  words: WordFacts[];
  /** Unknown words that were not another language, before the pattern. */
  candidates: number;
}

/**
 * The first stage of the Root finder: the words that are unknown (`misspelled` under their span's grammar),
 * not another language (routing, `other-script`, accepted by another loaded language, ignored), and
 * matching the pattern. A bad pattern is an error value.
 */
export function filterUnknownWords(
  words: readonly WordFacts[],
  pattern?: WordPattern,
): Result<FilteredWords> {
  const test = compileWordPattern(pattern);
  if (!test.ok) return test;
  const candidates = words.filter((w) => classifyWord(w) === "unknown");
  return {
    ok: true,
    value: { words: candidates.filter((w) => test.value(w.word)), candidates: candidates.length },
  };
}

/**
 * The facts a stored class stands for, so a class read earlier goes through `filterUnknownWords` again: only
 * `unknown` has this grammar's `misspelled` verdict and nothing that clears it.
 */
export function factsOfClass(word: string, count: number, cls: WordClass): WordFacts {
  const base = {
    word,
    count,
    routing: "own" as const,
    acceptedElsewhere: false,
    ignored: false,
  };
  switch (cls) {
    case "unknown":
      return { ...base, status: "misspelled" };
    case "accepted":
      return { ...base, status: "accepted" };
    case "ignored":
      return { ...base, ignored: true };
    case "other-language":
      return { ...base, routing: "elsewhere" };
    case "undecided":
      return { ...base, status: "incomplete" };
  }
}
