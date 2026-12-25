/**
 * The words of the spell Quick Fix menu, for a Writer (docs/personas.md). A Writer knows "word" and "word list", not
 * stem, class, gloss or analysis: entries that need those say so with `FOR_LINGUISTS` and sit below the plain ones.
 */
export const FOR_LINGUISTS = "(for linguists)";

/** Terms a Writer does not know; a Quick Fix title may use one only when it carries `FOR_LINGUISTS`. */
export const LINGUIST_TERMS = [
  "stem",
  "gloss",
  "msa",
  "analysis",
  "cap",
  "unparsed",
  "class",
] as const;

/**
 * The linguist terms a Writer-facing string uses without being marked `FOR_LINGUISTS` (plurals count). Every Quick
 * Fix title, built here or in spellcheck.ts, must give an empty list.
 */
export function jargonIn(text: string): string[] {
  if (text.includes(FOR_LINGUISTS)) return [];
  return LINGUIST_TERMS.filter((t) => new RegExp(`\\b${t}(e?s)?\\b`, "i").test(text));
}

/**
 * `Add "kitabu" as a new word: noun (for linguists)`, with `(so "vitabu" is recognized)` when the stem differs from the
 * word. Adding a stem changes the grammar's roots, which a Writer has no reason to do: it sits below "This word is fine".
 */
export function addStemTitle(stem: string, label: string, word: string): string {
  const parse = stem !== word ? ` (so "${word}" is recognized)` : "";
  return `Add "${stem}" as a new word: ${label}${parse} ${FOR_LINGUISTS}`;
}

export const addOtherTitle = (word: string): string =>
  `Add "${word}" with details ${FOR_LINGUISTS}...`;

/** The one Writer action that silences a word: it joins the project's word list (`file`), so no later check marks it. */
export const wordIsFineTitle = (word: string, file: string): string =>
  `This word is fine: stop marking "${word}" (kept in ${file})`;

/** Without a folder the word has nowhere to be kept; the entry stays so the Writer finds out why and what to do. */
export const wordIsFineNoFolderTitle = (word: string): string =>
  `This word is fine: stop marking "${word}" (needs a folder open)`;

/** What the Writer is told when a word cannot be kept because the file is open without a folder. */
export const OPEN_A_FOLDER =
  "Vern keeps the words you mark fine in a folder, and this file was opened on its own. Open the folder that holds it (File > Open Folder), then try again.";

/**
 * Shown disabled in the menu of a word whose file text is not the word (#472) when no replacement is offered. It is
 * also shown when the paragraph has not been read again after an edit, so it claims no more than that.
 */
export const MARKUP_NO_FIX_TITLE = "Fix to... (not offered here: change this word by hand)";
export const MARKUP_NO_FIX_REASON =
  "Vern cannot replace this word without risking the markup or note inside it, or has not finished reading the paragraph.";
/**
 * Shown disabled in the menu of a word whose file text is not the word (#693) when some suggestions can be written
 * over the markup or coded letter and others cannot.
 */
export const MARKUP_SOME_FIXES_OMITTED_TITLE =
  "Other suggestions are not offered here (change this word by hand)";
export const MARKUP_SOME_FIXES_OMITTED_REASON =
  "Vern cannot apply those suggestions without risking the markup or coded letter inside this word.";
/**
 * The entry that comes with PanGloss's first answer while it is still looking (#447). VS Code cannot refresh a menu
 * that is open, so the entry says what to do: choosing it waits for the final answer and opens the menu again.
 */
export const STILL_LOOKING_TITLE = "Still looking... (choose this to see the full list)";

export const EDIT_ADDED_TITLE = `Edit the words added to the grammar ${FOR_LINGUISTS}...`;

export const showDetailsTitle = (word: string): string =>
  `Show the grammar's reading of "${word}" ${FOR_LINGUISTS}`;
