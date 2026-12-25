import { join } from "node:path";
import { parse as parseToml } from "smol-toml";

/** The `format` of a word-lists document: the only one PanGloss (and so Vern) reads. */
export const WORD_LISTS_FORMAT = "pangloss-word-lists/v2";

/** The two lists of a language: words accepted as correct, and words a person asked not to be flagged. */
export type WordListKind = "accepted" | "ignored";

/** Where engine-owned user data lives in a workspace folder. */
export const PANGLOSS_DIR = ".pangloss";

/** A tag keeps its letters, digits and `-`; any other character becomes `~hex~`, so two tags never share a file. */
export const fileTag = (lang: string | undefined) =>
  (lang ?? "").replace(/[^A-Za-z0-9-]/g, (c) => `~${(c.codePointAt(0) ?? 0).toString(16)}~`) ||
  "default";

/** `<workspace folder>/.pangloss/word-lists.<language>.toml` (`default` when no language is known). */
export const wordListPath = (root: string, lang: string | undefined): string =>
  join(root, PANGLOSS_DIR, `word-lists.${fileTag(lang)}.toml`);

/** One language's lists, as PanGloss reads them: NFD, sorted by code point, no duplicates, no word in both. */
export interface WordLists {
  language: string;
  accepted: string[];
  ignored: string[];
}

/** A document PanGloss would refuse, said in words for the person. */
export class WordListsError extends Error {
  readonly line?: number;
  readonly column?: number;
  constructor(message: string, loc?: { line?: number; column?: number }) {
    super(message);
    this.name = "WordListsError";
    if (loc?.line !== undefined) this.line = loc.line;
    if (loc?.column !== undefined) this.column = loc.column;
  }
}

/** UTF-8 (code point) order, which is what PanGloss's sorted set writes; UTF-16 order differs above U+D800. */
export function compareCodePoints(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    let x = a.charCodeAt(i);
    let y = b.charCodeAt(i);
    if (x !== y) {
      // Surrogates (astral characters) sort after U+E000..U+FFFF in UTF-8, not before.
      if (x >= 0xd800 && y >= 0xd800) {
        x += x >= 0xe000 ? -0x800 : 0x2000;
        y += y >= 0xe000 ? -0x800 : 0x2000;
      }
      return x - y;
    }
  }
  return a.length - b.length;
}

/** What PanGloss counts as white space in an entry (Rust's `char::is_whitespace`). */
const WHITE_SPACE = /\p{White_Space}/u;

/** Every entry one word (not empty, no white space), NFD, sorted and deduplicated, as PanGloss reads a list. */
function normalizeList(language: string, name: string, words: readonly string[]): string[] {
  const out = new Set<string>();
  for (const w of words) {
    if (w === "" || WHITE_SPACE.test(w))
      throw new WordListsError(
        `word lists for ${JSON.stringify(language)}: ${JSON.stringify(w)} in ${JSON.stringify(name)} is not a single word (an entry is not empty and holds no whitespace)`,
      );
    out.add(w.normalize("NFD"));
  }
  return [...out].sort(compareCodePoints);
}

/** The lists of `language` with every entry normalized as PanGloss does. Throws `WordListsError` for a refusable one. */
export function normalizeWordLists(
  language: string,
  accepted: readonly string[],
  ignored: readonly string[],
): WordLists {
  if (language.trim() === "") throw new WordListsError('word lists: "language" is empty');
  if (language !== language.trim())
    throw new WordListsError(
      `word lists: "language" ${JSON.stringify(language)} has leading or trailing white space`,
    );
  const a = normalizeList(language, "accepted", accepted);
  const i = normalizeList(language, "ignored", ignored);
  const held = new Set(a);
  const both = i.find((w) => held.has(w));
  if (both !== undefined)
    throw new WordListsError(
      `word lists for ${JSON.stringify(language)}: the word ${JSON.stringify(both)} is in both "accepted" and "ignored"`,
    );
  return { language, accepted: a, ignored: i };
}

const KEYS = ["format", "language", "accepted", "ignored"];

const stringList = (doc: Record<string, unknown>, key: string): string[] => {
  const v = doc[key];
  if (v === undefined) throw new WordListsError(`word lists: ${JSON.stringify(key)} is missing`);
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string"))
    throw new WordListsError(`word lists: ${JSON.stringify(key)} must be a list of strings`);
  return v as string[];
};

/**
 * Converts a `smol-toml` parse error location (1-based line, 1-based UTF-16 column) to a 1-based Unicode scalar
 * column matching PanGloss `#1586`.
 */
export function tomlErrorLoc(source: string, e: unknown): { line?: number; column?: number } {
  const err = e as { line?: number; column?: number; col?: number };
  const line = typeof err.line === "number" && err.line >= 1 ? err.line : undefined;
  const rawCol = typeof err.column === "number" ? err.column : err.col;
  if (typeof rawCol !== "number" || rawCol < 1) {
    return line !== undefined ? { line } : {};
  }
  const lineText = line !== undefined ? source.split(/\r?\n/)[line - 1] : undefined;
  const column =
    lineText !== undefined
      ? [...lineText.slice(0, Math.min(rawCol - 1, lineText.length))].length + 1
      : rawCol;
  return { ...(line !== undefined ? { line } : {}), column };
}

/**
 * A `pangloss-word-lists/v2` document, read as PanGloss's `WordListsDocument::from_text` does: TOML with comments and
 * any array layout, an optional UTF-8 byte order mark, exactly the keys `format`, `language`, `accepted` and
 * `ignored`. Throws `WordListsError` for anything it would refuse.
 */
export function parseWordListsToml(text: string): WordLists {
  const source = text.replace(/^\uFEFF/, "");
  let doc: Record<string, unknown>;
  try {
    doc = parseToml(source) as Record<string, unknown>;
  } catch (e) {
    throw new WordListsError(
      `word lists: not valid TOML (${e instanceof Error ? (e.message.split("\n")[0] ?? "") : String(e)})`,
      tomlErrorLoc(source, e),
    );
  }
  if (doc.format === undefined)
    throw new WordListsError(`word lists: "format" is missing; expected "${WORD_LISTS_FORMAT}"`);
  if (doc.format !== WORD_LISTS_FORMAT)
    throw new WordListsError(
      `word lists: format ${JSON.stringify(doc.format)} is not the supported "${WORD_LISTS_FORMAT}"`,
    );
  const unknown = Object.keys(doc).find((k) => !KEYS.includes(k));
  if (unknown !== undefined)
    throw new WordListsError(`word lists: unknown key ${JSON.stringify(unknown)}`);
  if (typeof doc.language !== "string")
    throw new WordListsError(
      doc.language === undefined
        ? 'word lists: "language" is missing'
        : 'word lists: "language" must be a string',
    );
  return normalizeWordLists(doc.language, stringList(doc, "accepted"), stringList(doc, "ignored"));
}

/** A TOML basic string: quote, backslash and control characters escaped (`\uXXXX`), everything else literal. */
function tomlString(value: string): string {
  let out = '"';
  for (const c of value) {
    if (c === '"') out += '\\"';
    else if (c === "\\") out += "\\\\";
    else if (/\p{Cc}/u.test(c))
      out += `\\u${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
    else out += c;
  }
  return `${out}"`;
}

/**
 * The canonical text of the lists, byte for byte what PanGloss writes (`word-lists.md`): NFD, sorted, deduplicated,
 * one word per line, no comments, `\n` endings. A word in both lists is refused, as PanGloss refuses it.
 */
export function formatWordListsToml(
  language: string,
  accepted: readonly string[],
  ignored: readonly string[],
): string {
  const lists = normalizeWordLists(language, accepted, ignored);
  let text = `format = ${tomlString(WORD_LISTS_FORMAT)}\nlanguage = ${tomlString(lists.language)}\n`;
  for (const [name, words] of [
    ["accepted", lists.accepted],
    ["ignored", lists.ignored],
  ] as const) {
    if (words.length === 0) {
      text += `${name} = []\n`;
      continue;
    }
    text += `${name} = [\n`;
    for (const w of words) text += `  ${tomlString(w)},\n`;
    text += "]\n";
  }
  return text;
}

/**
 * The lists after `words` are put on `kind`: each word leaves the other list, as a word cannot be in both
 * (PanGloss refuses a document that has it in both). The result is normalized.
 */
export function withWords(
  lists: WordLists,
  kind: WordListKind,
  words: readonly string[],
): WordLists {
  const moved = new Set(words.map((w) => w.normalize("NFD")));
  const without = (l: readonly string[]) => l.filter((w) => !moved.has(w.normalize("NFD")));
  return normalizeWordLists(
    lists.language,
    kind === "accepted" ? [...lists.accepted, ...words] : without(lists.accepted),
    kind === "ignored" ? [...lists.ignored, ...words] : without(lists.ignored),
  );
}

/** The document that clears a language's lists in a serve (both empty): sent when a list file is deleted. */
export const emptyWordListsToml = (language: string): string =>
  formatWordListsToml(language, [], []);

/**
 * Where FieldWorks keeps its added-word dictionaries: `%APPDATA%\hunspell` on Windows. Elsewhere FieldWorks has
 * no fixed place, so the folder is the `vern.spell.fieldWorksWordLists` setting (`override`), and none without it.
 * `pangloss import-fieldworks-words` reads the Windows folder itself when it is given neither `--dic` nor `--dir`.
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
