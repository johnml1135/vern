import { spanFromUnits, type Unit } from "./offset-map.ts";
import type { Extractor, Span } from "./types.ts";

/**
 * USFM extractor: a small custom lexer, no word tokenizing. One span per paragraph-level block
 * (`\p`, `\q1`, `\s1`, `\mt1`, `\c`, ...); inline text, newlines and character markers stay in it.
 *
 * Skipped syntax (never in a span, gaps in the offset map):
 * - every marker itself (`\w`, `\+nd`, `\nd*`, `\v`) and the single whitespace after it;
 * - verse and chapter numbers (`\v 1-2`, `\c 3`) and the optional `//` line break;
 * - attribute lists in character markers (`\w word|lemma="x"\w*` keeps `word`);
 * - milestones (`\qt-s |sid="x"\*`, `\ts\*`) and `\zNamespace` markers (their text is kept).
 *
 * Non-prose, dropped with their content (see SKIP_LINE and SKIP_SPAN):
 * - line markers to end of line: `\id \ide \usfm \sts \rem \h \toc1-3 \tocN \cl \ib \r \mr \sr
 *   \periph \cat \esbe`;
 * - enclosed notes and references, to their closing marker: footnotes `\f \fe \ef`, cross references
 *   `\x \ex`, figures `\fig`, alternate numbers `\ca \cp \va \vp`, quotation references `\rq`.
 *
 * `~` decodes to a no-break space (one unit, raw length 1). Unknown markers are treated as paragraph
 * breaks and dropped, so their text becomes its own span.
 */

const SKIP_LINE = new Set([
  "id", "ide", "usfm", "sts", "rem", "h", "h1", "h2", "h3", "toc1", "toc2", "toc3", "tocN",
  "cl", "ib", "r", "mr", "sr", "periph", "cat", "esbe",
]); // biome-ignore format: a table
const SKIP_SPAN = new Set(["f", "fe", "ef", "x", "ex", "fig", "ca", "cp", "va", "vp", "rq"]);
const NUMBERED = new Set(["v", "c"]);
const CHAR = new Set([
  "add", "bk", "dc", "em", "jmp", "k", "nd", "ord", "pn", "png", "qt", "sig", "sls", "tl", "wj",
  "w", "wg", "wh", "wa", "bd", "it", "bdit", "no", "sc", "sup", "rb", "pro", "qac", "qs", "ndx",
  "litl", "lik", "liv", "fr", "fq", "fqa", "fk", "fl", "fw", "fp", "fv", "fdc", "fm", "ft",
  "xo", "xk", "xq", "xt", "xta", "xop", "xot", "xnt", "xdc", "th", "thr", "tc", "tcr", "va", "vp",
]); // biome-ignore format: a table

const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";

export const usfmExtractor: Extractor = {
  id: "usfm",
  kinds: ["usfm", "sfm"],
  extract(raw) {
    const spans: Span[] = [];
    let units: Unit[] = [];
    const flush = () => {
      let a = 0;
      let b = units.length;
      while (a < b && isSpace((units[a] as Unit).text)) a++;
      while (b > a && isSpace((units[b - 1] as Unit).text)) b--;
      if (b > a) {
        const { text, map, raw: r } = spanFromUnits(units.slice(a, b));
        spans.push({ text, raw: r, map });
      }
      units = [];
    };
    const n = raw.length;
    const eol = (from: number) => {
      let j = from;
      while (j < n && raw[j] !== "\n" && raw[j] !== "\r") j++;
      return j;
    };
    /** Position after the closing `\name*` (or `\*` when name is empty), or end of input. */
    const closer = (from: number, name: string) => {
      const marks = name === "" ? ["\\*"] : [`\\${name}*`, `\\+${name}*`];
      let best = n;
      for (const m of marks) {
        const k = raw.indexOf(m, from);
        if (k >= 0 && k + m.length < best) best = k + m.length;
      }
      return best;
    };
    let i = 0;
    while (i < n) {
      const c = raw[i] as string;
      if (c === "\\") {
        const m = /^\\(\+?)([A-Za-z][A-Za-z0-9]*)(-[se])?(\*?)/.exec(raw.slice(i, i + 40));
        if (raw[i + 1] === "*") {
          i += 2;
          continue;
        }
        if (!m) {
          i += 1; // a lone backslash is skipped
          continue;
        }
        const name = m[2] as string;
        const closing = m[4] === "*";
        i += m[0].length;
        if (m[3]) {
          // Milestone: skip through its `\*`.
          i = closer(i, "");
          continue;
        }
        if (closing) {
          continue;
        }
        if (isSpace(raw[i])) i += raw[i] === "\r" && raw[i + 1] === "\n" ? 2 : 1;
        if (SKIP_LINE.has(name)) {
          flush();
          i = eol(i);
        } else if (SKIP_SPAN.has(name)) {
          i = closer(i, name);
        } else if (name === "ts") {
          i = raw.startsWith("\\*", i) ? i + 2 : i;
          flush();
        } else if (NUMBERED.has(name)) {
          if (name === "c") flush();
          while (i < n && !isSpace(raw[i]) && raw[i] !== "\\") i++;
          if (isSpace(raw[i])) i += 1;
        } else if (CHAR.has(name) || name.startsWith("z") || m[1] === "+") {
          // Character or custom marker: text stays in the current span.
        } else {
          flush();
        }
        continue;
      }
      if (c === "|" && units.length > 0 && /\\\+?[A-Za-z0-9]+\*/.test(raw.slice(i, i + 200))) {
        // Attribute list of a character marker: skip to the next marker.
        while (i < n && raw[i] !== "\\") i++;
        continue;
      }
      if (c === "/" && raw[i + 1] === "/") {
        i += 2;
        continue;
      }
      if (c === "~") units.push({ text: " ", raw: i, rawLength: 1 });
      else units.push({ text: c, raw: i, rawLength: 1 });
      i++;
    }
    flush();
    return spans;
  },
};
