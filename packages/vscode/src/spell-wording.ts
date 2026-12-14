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

/** `Add "kitabu" as a new word: noun`, with `(so "vitabu" is recognised)` when the stem differs from the word. */
export function addStemTitle(stem: string, label: string, word: string): string {
  const parse = stem !== word ? ` (so "${word}" is recognised)` : "";
  return `Add "${stem}" as a new word: ${label}${parse}`;
}

export const addOtherTitle = (word: string): string =>
  `Add "${word}" with details ${FOR_LINGUISTS}...`;

export const ignoreTitle = (word: string, file: string): string =>
  `Ignore "${word}" (stop marking it; kept in ${file})`;

export const addToWordListTitle = (word: string, file: string): string =>
  `Add "${word}" to the word list (${file})`;

export const EDIT_ADDED_TITLE = `Edit the words added to the grammar ${FOR_LINGUISTS}...`;

export const showDetailsTitle = (word: string): string =>
  `Show the grammar's reading of "${word}" ${FOR_LINGUISTS}`;
