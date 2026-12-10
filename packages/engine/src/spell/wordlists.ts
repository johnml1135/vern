import { join } from "node:path";

/** The two plain word lists of a language (decisions O17): words accepted as correct, and words not to be flagged. */
export type WordListKind = "words" | "ignore";

/** Where engine-owned user data lives in a workspace folder. */
export const PANGLOSS_DIR = ".pangloss";

/** A tag keeps its letters, digits and `-`; any other character becomes `~hex~`, so two tags never share a file. */
const safe = (lang: string | undefined) =>
  (lang ?? "").replace(/[^A-Za-z0-9-]/g, (c) => `~${(c.codePointAt(0) ?? 0).toString(16)}~`) ||
  "default";

/** `<workspace folder>/.pangloss/<kind>.<language>.txt` (`default` when no language is known). */
export const wordListPath = (root: string, kind: WordListKind, lang: string | undefined): string =>
  join(root, PANGLOSS_DIR, `${kind}.${safe(lang)}.txt`);

/** One word per line, NFC; blank lines and lines starting with `#` are comments. */
export function parseWordList(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line !== "" && !line.startsWith("#")) out.add(line.normalize("NFC"));
  }
  return out;
}

/** The placeholder FieldWorks writes first into every added-word dictionary. */
const FIELDWORKS_PLACEHOLDER = "XXPatternWordDoNotDeleteXX";

/**
 * The words of a Hunspell `.dic` file as FieldWorks writes it: a count line, the placeholder, then one word per
 * line, each with optional `/flags` and optional morphological fields after whitespace. Both are dropped. NFC.
 */
export function parseHunspellDic(text: string): string[] {
  const words = new Set<string>();
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    if (i === 0 && /^\d+$/.test(line)) return;
    // The first unescaped `/` starts the flags; whitespace starts the morphological fields.
    const m = /^((?:\\.|[^/\s\\])+)/.exec(line);
    const word = (m?.[1] ?? "").replace(/\\(.)/g, "$1").normalize("NFC");
    if (word !== "" && word !== FIELDWORKS_PLACEHOLDER) words.add(word);
  });
  return [...words];
}

/** FieldWorks names a dictionary by the writing system's id with `-` turned into `_`: `fil_Latn_PH` is `fil-Latn-PH`. */
export const dictionaryTagOf = (fileStem: string): string => fileStem.replace(/_/g, "-");

/** `fil-Latn-PH` then `fil-Latn`, then `fil`: the tags a dictionary of that language may be stored under, most specific first. */
export function tagChain(tag: string): string[] {
  const parts = tag.split("-");
  const out: string[] = [];
  for (let n = parts.length; n >= 1; n--) out.push(parts.slice(0, n).join("-"));
  return out;
}

/**
 * Where FieldWorks keeps its added-word dictionaries: `%APPDATA%\hunspell` on Windows. Elsewhere FieldWorks has
 * no fixed place, so the folder is the `vern.spell.fieldWorksWordLists` setting (`override`), and none without it.
 */
export function fieldWorksWordListDir(
  platform: string,
  env: Readonly<Record<string, string | undefined>>,
  override?: string,
): string | undefined {
  if (override && override.trim() !== "") return override.trim();
  if (platform === "win32" && env.APPDATA) return join(env.APPDATA, "hunspell");
  return undefined;
}

/**
 * Which of `files` (`<id>.dic` names in the folder) carries the added words of the language `lang`: the file whose
 * tag equals it, else the most specific tag the language falls back to. Case does not matter.
 */
export function dictionaryFileFor(lang: string, files: readonly string[]): string | undefined {
  const byTag = new Map<string, string>();
  for (const f of files) {
    if (!/\.dic$/i.test(f)) continue;
    byTag.set(dictionaryTagOf(f.replace(/\.dic$/i, "")).toLowerCase(), f);
  }
  for (const t of tagChain(lang)) {
    const hit = byTag.get(t.toLowerCase());
    if (hit) return hit;
  }
  return undefined;
}
