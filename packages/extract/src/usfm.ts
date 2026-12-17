import { spanFromUnits, type Unit } from "./offset-map.ts";
import type { Diagnostic, Extractor, Span, SpanRole } from "./types.ts";
import {
  isCharacter,
  LABEL_SPAN,
  NOTE_MARKERS,
  NOTE_REFERENCE_MARKERS,
  SKIP_LINE,
  SKIP_SPAN,
} from "./usfm-markers.ts";

/**
 * USFM extractor: a small custom lexer, no word tokenizing. One span per paragraph-level block
 * (`\p`, `\q1`, `\s1`, `\mt1`, `\c`, ...); inline text, newlines and character markers stay in it.
 *
 * Skipped syntax (never in a span, gaps in the offset map):
 * - every marker itself (`\w`, `\+nd`, `\nd*`, `\v`) and the single whitespace after it;
 * - verse and chapter numbers (`\v 1-2`, `\c 3`); a verse marker between two words leaves one space
 *   (mapped to the marker) so they do not glue;
 * - the optional line break `//`, only when whitespace or an edge touches it (`http://x` is kept);
 * - attribute lists in character markers (`\w word|lemma="x"\w*` keeps `word`);
 * - milestones (`\qt-s |sid="x"\*`, `\ts\*`) and `\zNamespace` markers (their text is kept).
 *
 * Marker categories come from the generated 3.1 table (see usfm-markers.ts).
 * Extracted as their own spans: `\h \toc1 \toc2 \cl` lines (role `label`) and `\fig` captions (role
 * `caption`; USFM 3: the text before the first `|`; legacy `DESC|file|size|loc|copy|CAP|ref`: field 6),
 * per the lead's decision on #24. Footnote and cross-reference bodies (`\f \fe \ef \efe \x \ex`) are
 * one span each with role `note`: the text without the caller and without `\fr \fv \fm \xo \xt`
 * style references. Spans come in document order; a note span follows the paragraph that holds it.
 * An unclosed note or figure still yields its span (it ends at the next verse, chapter or paragraph
 * marker) and a warning diagnostic.
 * Non-prose, dropped with their content (see SKIP_LINE and SKIP_SPAN):
 * - line markers to end of line: `\id \ide \usfm \sts \rem \toc3 \ib \r \mr \sr
 *   \periph \esbe \cp \restore \pubinfo \toca1-3 \ie`;
 * - enclosed references, to their closing marker: alternate numbers `\ca \va \vp`, quotation
 *   references `\rq`, `\ior`, and the note category `\cat`.
 *
 * `~` decodes to a no-break space (one unit, raw length 1). A marker not in the tables is a character
 * marker when its `\name*` closer appears before the next paragraph-level marker; otherwise it is a
 * paragraph break and dropped, so its text becomes its own span. `|` starts an attribute list only
 * inside an open character marker.
 */

const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";
const inline = (name: string) => isCharacter(name) || SKIP_SPAN.has(name);

/**
 * `raw.indexOf(needle, from)`, but looks no further than `end` and finds only a match that lies wholly
 * before it, so the cost is the size of the range and not of the rest of the file. `needle` starts with
 * a backslash.
 */
function indexBefore(raw: string, needle: string, from: number, end: number): number {
  const last = Math.min(end, raw.length) - needle.length;
  for (let k = from; k <= last; k++) {
    if (raw.charCodeAt(k) === 92 && raw.startsWith(needle, k)) return k;
  }
  return -1;
}

/**
 * Scans forward from `from` for `\name*` (or `\+name*`). Stops without consuming at the next `\v`,
 * `\c` or paragraph-level marker. `end` is after the closer, or where the scan stopped.
 */
function scan(raw: string, from: number, name: string): { end: number; closed: boolean } {
  const re = /\\(\+?)([A-Za-z][A-Za-z0-9]*)(-[se])?(\*?)/g;
  re.lastIndex = from;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    const mn = m[2] as string;
    if (m[4] === "*" && mn === name) return { end: m.index + m[0].length, closed: true };
    if (m[4] === "*" || m[3] || m[1] || inline(mn)) continue;
    return { end: m.index, closed: false }; // \v, \c or a paragraph-level marker
  }
  return { end: raw.length, closed: false };
}

/**
 * Pushes a `\fig` caption as its own span. `[from, end)` runs from after the marker to after the closer.
 * USFM 3: the text before the first `|`. Legacy `DESC|file|size|loc|copy|CAP|ref` (no `=`): field 6.
 */
function figCaption(
  raw: string,
  from: number,
  end: number,
  push: (text: string, at: number) => void,
  flush: (as?: SpanRole) => void,
): void {
  const back = raw.lastIndexOf("\\", end - 1);
  const closed = back >= from && /^\\\+?fig\*$/.test(raw.slice(back, end));
  const stop = closed ? back : end;
  const body = raw.slice(from, stop);
  const bars: number[] = [];
  for (let k = body.indexOf("|"); k >= 0; k = body.indexOf("|", k + 1)) bars.push(k);
  let a = 0;
  let b = bars[0] ?? body.length;
  if (!body.includes("=") && bars.length >= 5) {
    a = (bars[4] as number) + 1;
    b = bars[5] ?? body.length;
  }
  flush();
  for (let k = a; k < b; k++) push(body[k] as string, from + k);
  flush("caption");
}

/**
 * The body of a note, `[from, end)` (after the marker, before the closer): drops the caller token and
 * the text of reference markers, keeps the rest. Returns its units; the caller builds the span.
 */
function noteUnits(raw: string, from: number, end: number): Unit[] {
  const units: Unit[] = [];
  let i = from;
  while (i < end && isSpace(raw[i])) i++;
  if (i < end && raw[i] !== "\\") while (i < end && !isSpace(raw[i])) i++; // the caller: `+`, `-` or a char
  let skipping: string | undefined; // a reference marker whose text is dropped
  const open: string[] = []; // character markers with a closer, for `|` attribute lists
  let attrs = false;
  let gap = false; // something was dropped since the last kept unit
  while (i < end) {
    const c = raw[i] as string;
    if (c === "\\") {
      if (raw[i + 1] === "*") {
        i += 2; // a stray closer
        continue;
      }
      const m = /^\\(\+?)([A-Za-z][A-Za-z0-9]*)(-[se])?(\*?)/.exec(
        raw.slice(i, Math.min(end, i + 40)),
      );
      attrs = false;
      gap = true;
      if (!m) {
        i++;
        continue;
      }
      i += m[0].length;
      const name = m[2] as string;
      if (m[3]) {
        const k = indexBefore(raw, "\\*", i, end);
        i = k < 0 ? end : k + 2;
        continue;
      }
      if (m[4] === "*") {
        if (name === skipping) skipping = undefined;
        const k = open.lastIndexOf(name);
        if (k >= 0) open.length = k;
        continue;
      }
      if (isSpace(raw[i])) i += raw[i] === "\r" && raw[i + 1] === "\n" ? 2 : 1;
      skipping = NOTE_REFERENCE_MARKERS.has(name) || SKIP_SPAN.has(name) ? name : undefined;
      if (indexBefore(raw, `\\${m[1]}${name}*`, i, end) >= 0) open.push(name);
      continue;
    }
    if (c === "|" && open.length > 0) attrs = true;
    if (skipping || attrs) {
      gap = true;
    } else if (
      c === "/" &&
      raw[i + 1] === "/" &&
      (i === from || isSpace(raw[i - 1]) || i + 2 >= end || isSpace(raw[i + 2]))
    ) {
      i += 2; // the optional line break
      gap = true;
      continue;
    } else if (!(gap && isSpace(c) && isSpace(units[units.length - 1]?.text))) {
      units.push({ text: c === "~" ? "\u00A0" : c, raw: i, rawLength: 1 });
      gap = false;
    }
    i++;
  }
  return units;
}

export const usfmExtractor: Extractor = {
  id: "usfm",
  kinds: ["usfm", "sfm"],
  extract(raw) {
    const spans: Span[] = [];
    const diagnostics: Diagnostic[] = [];
    let role: SpanRole = "prose"; // role of the paragraph being read
    let units: Unit[] = [];
    let open: string[] = []; // open character markers, for `|` attribute lists
    let boundary: { raw: number; length: number } | undefined; // a skipped verse number
    const flush = (as: SpanRole = role) => {
      let a = 0;
      let b = units.length;
      while (a < b && isSpace((units[a] as Unit).text)) a++;
      while (b > a && isSpace((units[b - 1] as Unit).text)) b--;
      if (b > a) {
        const { text, map, raw: r } = spanFromUnits(units.slice(a, b));
        spans.push(as === "prose" ? { text, raw: r, map } : { text, raw: r, map, role: as });
      }
      units = [];
      open = [];
      boundary = undefined;
    };
    const push = (text: string, at: number) => {
      const last = units[units.length - 1];
      if (boundary && last && !isSpace(last.text) && !isSpace(text)) {
        units.push({ text: " ", raw: boundary.raw, rawLength: boundary.length });
      }
      boundary = undefined;
      units.push({ text, raw: at, rawLength: 1 });
    };
    const note = (name: string, start: number, from: number): number => {
      const { end, closed } = scan(raw, from, name);
      const stop = closed ? raw.lastIndexOf("\\", end - 1) : end;
      const u = noteUnits(raw, from, stop);
      let a = 0;
      let b = u.length;
      while (a < b && isSpace((u[a] as Unit).text)) a++;
      while (b > a && isSpace((u[b - 1] as Unit).text)) b--;
      if (b > a) {
        const { text, map, raw: r } = spanFromUnits(u.slice(a, b));
        spans.push({ text, raw: r, map, role: "note" });
      }
      if (!closed) {
        diagnostics.push({
          severity: "warning",
          code: "usfm.unclosed-note",
          raw: [start, end],
          message: `\\${name} has no closing \\${name}*; it ends at the next verse, chapter or paragraph marker`,
        });
      }
      return end;
    };
    const n = raw.length;
    const eol = (from: number) => {
      let j = from;
      while (j < n && raw[j] !== "\n" && raw[j] !== "\r") j++;
      return j;
    };
    let i = raw.charCodeAt(0) === 0xfeff ? 1 : 0; // a leading byte order mark is no text
    while (i < n) {
      const c = raw[i] as string;
      if (c === "\\") {
        if (raw[i + 1] === "*") {
          i += 2;
          continue;
        }
        const start = i;
        const m = /^\\(\+?)([A-Za-z][A-Za-z0-9]*)(-[se])?(\*?)/.exec(raw.slice(i, i + 40));
        if (!m) {
          i += 1; // a lone backslash is skipped
          continue;
        }
        const name = m[2] as string;
        i += m[0].length;
        if (m[3]) {
          const k = raw.indexOf("\\*", i); // milestone: through its `\*`
          i = k < 0 ? n : k + 2;
          continue;
        }
        if (m[4] === "*") {
          const k = open.lastIndexOf(name);
          if (k >= 0) open.length = k;
          continue;
        }
        if (isSpace(raw[i])) i += raw[i] === "\r" && raw[i + 1] === "\n" ? 2 : 1;
        if (SKIP_LINE.has(name)) {
          flush();
          role = "prose";
          i = eol(i);
        } else if (name === "fig") {
          const { end, closed } = scan(raw, i, "fig");
          if (!closed) {
            diagnostics.push({
              severity: "warning",
              code: "usfm.unclosed-marker",
              raw: [start, end],
              message:
                "\\fig has no closing \\fig*; it ends at the next verse, chapter or paragraph marker",
            });
          }
          figCaption(raw, i, end, (text, at) => push(text, at), flush);
          i = end;
        } else if (NOTE_MARKERS.has(name)) {
          i = note(name, start, i);
        } else if (SKIP_SPAN.has(name)) {
          i = scan(raw, i, name).end;
        } else if (name === "ts") {
          i = raw.startsWith("\\*", i) ? i + 2 : i;
          flush();
          role = "prose";
        } else if (name === "v" || name === "c") {
          if (name === "c") {
            flush();
            role = "prose";
          }
          while (i < n && !isSpace(raw[i]) && raw[i] !== "\\") i++;
          if (isSpace(raw[i])) i += 1;
          if (name === "v") boundary = { raw: start, length: i - start };
        } else if (isCharacter(name) || m[1] === "+") {
          open.push(name);
        } else if (scan(raw, i, name).closed) {
          open.push(name); // unknown marker with a closer: a character marker
        } else {
          flush();
          role = LABEL_SPAN.has(name) ? "label" : "prose";
        }
        continue;
      }
      if (c === "|" && open.length > 0) {
        // Attribute list of a character marker: skip to the next marker.
        while (i < n && raw[i] !== "\\") i++;
        continue;
      }
      if (
        c === "/" &&
        raw[i + 1] === "/" &&
        (i === 0 || isSpace(raw[i - 1]) || i + 2 >= n || isSpace(raw[i + 2]))
      ) {
        i += 2;
        continue;
      }
      push(c === "~" ? "\u00A0" : c, i);
      i++;
    }
    flush();
    spans.sort((x, y) => x.raw[0] - y.raw[0] || y.raw[1] - x.raw[1]); // document order, notes after their paragraph
    return { spans, diagnostics };
  },
};
