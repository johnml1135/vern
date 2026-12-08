/**
 * Which decoded string literals count as prose. A string is checked only when all of these hold:
 *  - it has internal whitespace and at least two letter words after placeholders (`{x}`, `%s`, `${x}`)
 *    are removed. That one rule drops identifiers, keys, enum names, URLs, paths, MIME types, CSS
 *    tokens and format-only strings ("%d/%d"), because none of them has two words;
 *  - it does not start like a path (`/`, `./`, `../`, `~/`, `C:\`);
 *  - it is not a date or time pattern ("yyyy-MM-dd HH:mm");
 *  - at least 60% of its non-space characters are letters, which drops code fragments and
 *    expressions ("a === b", "SELECT * FROM t WHERE x = 1" survives; that is a known false positive).
 * Single-word labels ("Cancel") are skipped on purpose: they cannot be told from identifiers.
 * Comments and docstrings are always prose unless they hold no letter or are tool directives.
 */
const PLACEHOLDER = /\$\{[^}]*\}|\{[^{}]*\}|%[-+ #0]*\d*(?:\.\d+)?[a-zA-Z@%]/g;
const PATH_START = /^\s*(?:[A-Za-z]:[\\/]|\.{0,2}[\\/]|~[\\/])/;
const DATE_PATTERN = /^[yMdHhmsStTzZ\-/:.,\s]+$/;
const WORD = /\p{L}[\p{L}\p{M}'’]*/gu;

export function looksLikeProse(text: string): boolean {
  const stripped = text.replace(PLACEHOLDER, " ");
  if (!/\S\s+\S/.test(stripped.trim())) return false;
  if (PATH_START.test(stripped) || DATE_PATTERN.test(stripped.trim())) return false;
  const words = stripped.match(WORD) ?? [];
  if (words.length < 2) return false;
  const nonSpace = stripped.replace(/\s/g, "");
  const letters = (nonSpace.match(/\p{L}/gu) ?? []).length;
  return letters / [...nonSpace].length >= 0.6;
}

/** Comment text worth checking: has a letter and is not a linter, type-checker or region directive. */
const DIRECTIVE =
  /^\s*(?:@ts-[\w-]+|eslint[\w-]*|prettier-ignore|biome-ignore|istanbul\b|c8\b|jshint|global\b|noqa\b|pylint:|pragma:|type:|fmt:|isort:|mypy:|pyright:|-\*-|region\b|endregion\b|ReSharper|resharper|rustfmt|clippy|<reference|lint:|#region|#endregion)/;

export function isDirective(content: string): boolean {
  return DIRECTIVE.test(content);
}

export function hasLetter(text: string): boolean {
  return /\p{L}/u.test(text);
}
