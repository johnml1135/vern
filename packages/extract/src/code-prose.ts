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
 *  - it is not code-shaped (see {@link isCodeShaped}): SQL statements, HTTP header lines with a known
 *    header name, and strings that are only MIME types. HTML is handled earlier: its tags are markup
 *    and the text between them is checked.
 * Accepted false positives: other code with prose-shaped words (shell commands, log formats, header
 * names outside the vocabulary). Accepted false negatives: single-word labels ("Cancel", they cannot
 * be told from identifiers), a one-word half of a concatenation ("Hello, " "world"), and prose that
 * is exactly a statement ("DELETE FROM users WHERE id").
 * Policy: a filter drops text only when it is near-certainly not prose; leaking a little code is
 * cheaper than losing prose silently.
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

const ID = '[\\w.`"]+';
// Statement shapes, not keywords: "DELETE FROM the queue is not allowed" and "ALTER TABLE statement
// failed" are prose, "DELETE FROM users WHERE ..." is not.
const SQL = [
  new RegExp(
    `^SELECT\\s+(?:\\*|${ID}(?:\\s*,\\s*${ID})*|[A-Z]+\\([^)]*\\))\\s+FROM\\s+${ID}(?:\\s|;|$)`,
  ),
  new RegExp(`^INSERT\\s+INTO\\s+${ID}\\s*(?:\\(|VALUES\\b|SELECT\\b|DEFAULT\\b)`),
  new RegExp(`^UPDATE\\s+${ID}\\s+SET\\s+${ID}\\s*=`),
  new RegExp(`^DELETE\\s+FROM\\s+${ID}\\s*(?:WHERE\\b|;|$)`),
  new RegExp(
    `^(?:CREATE|ALTER|DROP)\\s+(?:TABLE|INDEX|VIEW|DATABASE)\\s+(?:IF\\s+(?:NOT\\s+)?EXISTS\\s+)?${ID}\\s*(?:\\(|;|$|ADD\\b|DROP\\b|RENAME\\b|ALTER\\b|ON\\b)`,
  ),
];
// Known header names only, so "Re-enter: the password does not match" is prose. The value must not
// be a run of plain words ("Set-Cookie: session expired, please log in").
const HTTP_HEADER =
  /^(?:Content-[A-Za-z-]+|Accept(?:-[A-Za-z-]+)?|Access-Control-[A-Za-z-]+|Authorization|Proxy-Authorization|Cache-Control|Cookie|Set-Cookie|User-Agent|If-[A-Za-z-]+|X-[A-Za-z0-9-]+|Transfer-Encoding|WWW-Authenticate|Last-Modified|Retry-After|Strict-Transport-Security|Sec-[A-Za-z-]+)\s*:\s*(\S.*)$/;
const PLAIN_WORDS = /\b[A-Za-z]+\s+[A-Za-z]+\s+[A-Za-z]+\b/;
const MIME_TYPE =
  "(?:application|text|image|audio|video|multipart|font|message|model|\\*)/[\\w.+*-]+";
// The whole string is MIME types, optionally with parameters: "text/html; charset=utf-8".
const MIME_LIST = new RegExp(`^${MIME_TYPE}(?:\\s*[;,]\\s*(?:${MIME_TYPE}|[\\w-]+=[^,;\\s]+))*$`);

/**
 * Strings that read as words but are code, matched by shape so prose that shares words survives:
 * SQL statements (upper-case keywords), HTTP header lines with a known header name and a value that
 * is not plain words, and strings that are only MIME types.
 */
export function isCodeShaped(text: string): boolean {
  const header = HTTP_HEADER.exec(text);
  if (header && !PLAIN_WORDS.test(header[1] as string)) return true;
  return SQL.some((re) => re.test(text)) || MIME_LIST.test(text);
}

const W = "[\\w.$]+";
/** Each rule matches real syntax; none matches a line of plain words. The flag: reject a line ending in sentence punctuation. */
const CODE_LINE: [RegExp, boolean][] = [
  [/^[})\]]+[;,]?$/, false],
  [/^\}\s*(?:else|catch|finally)?[^.!?]*\{$/, false],
  [new RegExp(`^(?:return|break|continue|throw)(?:\\s+${W})?;$`), false],
  // a call or assignment statement ending in `;`; three plain words in a row make it prose
  [
    /^(?!.*\b[a-z]+\s+[a-z]+\s+[a-z]+\b)(?:(?:const|let|var|await|new|delete|typeof)\s+)*[\w.$]+(?:\[[^\]]*\])?\s*(?:\(.*\)|(?:[-+*/|&]|\?\?)?=\s*[^=\s].*)\s*;$/,
    false,
  ],
  [/^(?:if|for|while|switch|catch)\s*\(.*\)\s*\{$/, false],
  [/^(?:else|try|do|finally)\s*\{$/, false],
  [
    /^(?:fn|function|class|struct|impl|enum|interface|namespace)\s+[\w<>:]+\s*(?:\([^)]*\))?\s*\{$/,
    false,
  ],
  [/^(?:if|elif|while)\s+[^:]*(?:==|!=|<=|>=|\w\([^)]*\))[^:]*:$/, true],
  [/^def\s+\w+\(.*\)(?:\s*->\s*[\w[\], .]+)?:$/, true],
  [/^class\s+\w+\(.*\):$/, true],
  [/^for\s+\w+\s+in\s+[\w.]+\(.*\):$/, true],
  [/^import\s+\w+(?:\.\w+)+(?:\s+as\s+\w+)?;?$/, true],
  [/^import\s+\w+\s+as\s+\w+$/, true],
  [/^import\s+(?:\w+|\{[^}]*\}|\*\s+as\s+\w+)\s+from\s+['"][^'"]+['"];?$/, true],
  [/^from\s+[\w.]+\s+import\s+[\w., *]+$/, true],
  [/^using\s+\w+(?:\.\w+)+;$/, true],
  [/^use\s+\w+(?:::[\w{}*, ]+)+;$/, true],
  [/^[\w.$]+\([^()]+\)$/, true],
  // assignment, unless the right side is three plain words in a row
  [
    /^(?=[\w.$]+(?:\[[^\]]*\])?\s*(?:[-+*/|&]|\?\?)?=\s*[^=\s])(?!.*=\s*.*[a-z]+\s+[a-z]+\s+[a-z]+).*[([{"'`;\d]/,
    true,
  ],
];

/**
 * Commented-out code: every non-blank line of a plain (not doc) comment is a statement by shape
 * (a closer, `foo(bar);`, `if (x) {`, `else:`, `def f(a):`, `import a.b`, `x = f(1)`). Lines of plain
 * words never match, even when they start with `if`, `for`, `import` or `from` or end in `:` or `;`
 * ("for example:", "import the data from the server", "Placeholders are {name} and {count}").
 */
export function looksLikeCode(text: string): boolean {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (lines.length === 0) return false;
  const strong = (l: string) =>
    CODE_LINE.some(([re, plain]) => re.test(l) && !(plain && /[.!?]$/.test(l)));
  // "else:" alone could be a lead-in; it counts as code only beside real statements.
  const weak = (l: string) => /^(?:else|try|finally):$/.test(l);
  return lines.some(strong) && lines.every((l) => strong(l) || weak(l));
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
