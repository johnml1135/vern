/**
 * Which decoded string literals count as prose. Placeholders (`{x}`, `{}`, `%d`, `${x}`) are markup:
 * they are removed before counting, and a string needs prose words around them. A string is checked
 * only when all of these hold:
 *  - it has internal whitespace and either at least two letter words, or one letter word next to at
 *    least one placeholder ("{} files", "Hello, {name}!", "%d files"). A single word with a trailing
 *    ellipsis ("Loading...") also passes. That drops identifiers, keys, enum names, URLs, paths,
 *    MIME types, CSS tokens and format-only strings ("%d/%d", "{0}"), none of which have prose words;
 *  - it does not start like a path (`/`, `./`, `../`, `~/`, `C:\`);
 *  - it is not a date or time pattern ("yyyy-MM-dd HH:mm");
 *  - at least 60% of its non-space characters are letters, which drops code fragments and
 *    expressions ("a === b").
 *  - it is not code-shaped (see {@link isCodeShaped}): SQL statements, HTTP header lines and MIME
 *    types. HTML is handled earlier: its tags are markup and the text between them is checked.
 * Accepted false positives: other code with prose-shaped words (shell commands, log formats). Accepted
 * false negatives: prose that quotes a MIME type ("Use text/plain"), prose that opens like a header
 * ("Self-help: read this"), and single-word labels ("Cancel", they cannot be told from identifiers) and a one-word
 * half of a concatenation ("Hello, " "world").
 * Comments and docstrings are always prose unless they hold no letter or are tool directives.
 */
const PLACEHOLDER = /\$\{[^}]*\}|\{[^{}]*\}|%[-+ #0]*\d*(?:\.\d+)?[a-zA-Z@%]/g;
const PATH_START = /^\s*(?:[A-Za-z]:[\\/]|\.{0,2}[\\/]|~[\\/])/;
const DATE_PATTERN = /^[yMdHhmsStTzZ\-/:.,\s]+$/;
const WORD = /\p{L}[\p{L}\p{M}'\u2019]*/gu;
const ELLIPSIS_LABEL = /^\p{L}[\p{L}\p{M}'\u2019]*(?:\.\.\.|\u2026)$/u;

/** `skipped` counts interpolations already removed from `text` (`${n}`, `{x}` in f-strings): placeholders too. */
export function looksLikeProse(text: string, skipped = 0): boolean {
  const trimmed = text.trim();
  if (ELLIPSIS_LABEL.test(trimmed)) return true;
  const placeholders = (trimmed.match(PLACEHOLDER) ?? []).length + skipped;
  const stripped = trimmed.replace(PLACEHOLDER, " ");
  if (!(skipped > 0 ? /\s/.test(text) : /\S\s+\S/.test(trimmed))) return false;
  if (PATH_START.test(stripped) || DATE_PATTERN.test(stripped.trim())) return false;
  if (isCodeShaped(stripped.trim())) return false;
  const words = stripped.match(WORD) ?? [];
  if (words.length < (placeholders > 0 ? 1 : 2)) return false;
  const nonSpace = stripped.replace(/\s/g, "");
  const letters = (nonSpace.match(/\p{L}/gu) ?? []).length;
  return letters / [...nonSpace].length >= 0.6;
}

const SQL =
  /^(?:SELECT\s.+\sFROM\s|INSERT\s+INTO\s|UPDATE\s+\S+\s+SET\s|DELETE\s+FROM\s|(?:CREATE|ALTER|DROP)\s+(?:TABLE|INDEX|VIEW|DATABASE)\s)/;
const HTTP_HEADER = /^[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+\s*:\s*\S/;
const MIME = /\b(?:application|text|image|audio|video|multipart|font|message|model)\/[\w.+*-]+/;

/**
 * Strings that read as words but are code: SQL (upper-case keywords, so "Select a file from the
 * list" stays prose), a hyphenated HTTP header line ("Content-Type: application/json") and anything
 * holding a MIME type.
 */
export function isCodeShaped(text: string): boolean {
  return SQL.test(text) || HTTP_HEADER.test(text) || MIME.test(text);
}

const CODE_LINE = [
  /[;{}]$/,
  /^[})\]]/,
  /^(?:if|for|while|switch|catch)\s*\(.*\)\s*\{?$/,
  /^(?:def|class|if|elif|else|for|while|try|except|finally|with|fn|impl)\b[^.!?]*:$/,
  /^(?:import|from)\s+[\w.*{}, ]+(?:\s+(?:import|from)\b.*)?$/,
  /^[\w.$]+\([^()]*\)$/,
  /^[\w.$]+(?:\[[^\]]*\])?\s*(?:[-+*/|&]|\?\?)?=\s*[^=\s].*[([{"'`;\d]/,
];

/**
 * Commented-out code: every non-blank line of a plain (not doc) comment looks like a statement
 * (ends in `;`, `{` or `}`, a call or assignment without sentence punctuation, a block header).
 * A comment that merely mentions code ("call foo() to reset the counter.") ends in a period and stays.
 */
export function looksLikeCode(text: string): boolean {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (lines.length === 0) return false;
  return lines.every((l) => CODE_LINE.some((re, i) => re.test(l) && (i < 2 || !/[.!?]$/.test(l))));
}

/** Linter, type-checker, region and source-map directives. Anchored so "global state is shared" stays prose. */
const DIRECTIVE = new RegExp(
  `^\\s*(?:${[
    "@ts-(?:ignore|expect-error|nocheck|check)\\b",
    "eslint-(?:disable|enable|env)\\b",
    "eslint\\s+[\\w@/-]+\\s*:",
    "(?:prettier|biome)-ignore\\b",
    "(?:istanbul|c8|v8)\\s+ignore\\b",
    "jshint\\s+[\\w-]+\\s*(?::|$)",
    "globals?\\s+[\\w$]+(?:\\s*,\\s*[\\w$:]+)*\\s*$",
    "noqa(?::|\\s*$)",
    "(?:pylint|pragma|mypy|pyright|isort|lint|rustfmt|clippy):",
    "type:\\s*ignore",
    "fmt:\\s*(?:on|off|skip)\\b",
    "-\\*-",
    "#(?:end)?region\\b",
    "(?:end)?region\\s*$",
    "[Rr]e[Ss]harper\\s+\\w+",
    "<reference\\b",
    "#\\s*source(?:Mapping)?URL=",
  ].join("|")})`,
);

export function isDirective(content: string): boolean {
  return DIRECTIVE.test(content);
}

export function hasLetter(text: string): boolean {
  return /\p{L}/u.test(text);
}
