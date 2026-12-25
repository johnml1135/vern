import {
  UsfmPreserveWhitespaceMode,
  UsfmTokenizer,
  UsfmTokenType,
} from "@sillsdev/machine/corpora";
import type { UsfmBlockContext } from "./blocks/types.ts";
import { bomLength, spanFromUnits, type Unit } from "./offset-map.ts";
import type { Diagnostic, Extraction, Extractor, Span, SpanRole } from "./types.ts";
import {
  getUsfmStylesheet,
  isBlockCutMarker,
  isCharacter,
  isNoteMarker,
  isSkipSpan,
  LABEL_SPAN,
  NOTE_REFERENCE_MARKERS,
  SKIP_LINE,
} from "./usfm-markers.ts";

/**
 * USFM extractor backed by `@sillsdev/machine/corpora`'s `UsfmTokenizer` and `UsfmStylesheet`.
 * Produces one span per paragraph-level block (plus `label`, `caption`, and `note` spans in document
 * order, with notes after the paragraph holding them) and exact UTF-16 offset maps back to raw text.
 *
 * Works both on a whole file (`usfmExtractor.extract`) and on a single block cut at paragraph, chapter,
 * or book markers (`extractUsfmBlock(raw, offset, context)`).
 */

const isSpace = (c: string | undefined): boolean =>
  c === " " || c === "\t" || c === "\n" || c === "\r";

let cachedTokenizer: UsfmTokenizer | undefined;
const getTokenizer = (): UsfmTokenizer => {
  if (!cachedTokenizer) {
    cachedTokenizer = new UsfmTokenizer(getUsfmStylesheet());
  }
  return cachedTokenizer;
};

/** Builds a 1-based line-number -> 0-based UTF-16 offset table in one O(N) pass. */
function buildLineStarts(src: string): number[] {
  const starts = [0];
  for (let i = 0; i < src.length; i++) {
    if (src.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

const trimUnits = (units: Unit[]): Unit[] => {
  let a = 0;
  let b = units.length;
  while (a < b && isSpace((units[a] as Unit).text)) a++;
  while (b > a && isSpace((units[b - 1] as Unit).text)) b--;
  return units.slice(a, b);
};

/**
 * Finds the exact start of `text` in `src`, preferring the tokenizer's `(lineNumber, columnNumber)`
 * offset and falling back to a short bounded scan from `cursor` (for `\ts\*` / `\id` where
 * `UsfmTokenizer` misreports the following newline's column).
 */
function resolveTextOffset(src: string, text: string, guessed: number, cursor: number): number {
  if (guessed >= 0 && guessed + text.length <= src.length && src.startsWith(text, guessed)) {
    return guessed;
  }
  const bound = Math.min(src.length, cursor + 64);
  const last = bound - text.length;
  for (let k = cursor; k <= last; k++) {
    if (src.startsWith(text, k)) return k;
  }
  return guessed >= 0 ? guessed : cursor;
}

/** Finds the offset of `\marker` (e.g., `\p`, `\w`, `\+nd*`) near `guessed`/`cursor`. */
function resolveMarkerOffset(
  src: string,
  rawMarker: string,
  guessed: number,
  cursor: number,
): number {
  const needle = `\\${rawMarker}`;
  if (guessed >= 0 && src.startsWith(needle, guessed)) return guessed;
  const bound = Math.min(src.length, cursor + 64);
  for (let k = cursor; k < bound; k++) {
    if (src.charCodeAt(k) === 92 && src.startsWith(needle, k)) return k;
  }
  return Math.max(cursor, guessed);
}

/** Length of the single separator whitespace immediately after a marker token (CRLF counts as 2). */
const markerSpaceLen = (text: string): number =>
  text[0] === "\r" && text[1] === "\n" ? 2 : isSpace(text[0]) ? 1 : 0;

const UNCLOSED_MILESTONE_RE = /^\\([A-Za-z][A-Za-z0-9]*-[se])(?=[\s|]|$)/;
const ATTR_PAIR_RE = /^[A-Za-z][A-Za-z0-9_-]*[ \t]*=[ \t]*"[^"\r\n]*"/;
const ATTR_UNCLOSED_RE = /^[A-Za-z][A-Za-z0-9_-]*[ \t]*=[ \t]*(?:"[^"\r\n]*)?/;
const BARE_ATTR_RE = /^[^\s\\]+/;

/**
 * Advances past optional USFM 3 milestone attributes (`|key="value" ...`, an unclosed attribute
 * while typing, or a single bare `|value`) starting at `from`. Stops before trailing whitespace so
 * prose after an unfinished milestone keeps its exact offset and single-space separation.
 */
function skipMilestoneAttrs(text: string, from: number): number {
  let k = from;
  while (k < text.length && (text[k] === " " || text[k] === "\t")) k++;
  if (text[k] !== "|") return from;
  k++;
  while (k < text.length && (text[k] === " " || text[k] === "\t")) k++;
  let consumed = 0;
  let lastAttrEnd = k;
  while (k < text.length) {
    const rest = text.slice(k);
    const pair = ATTR_PAIR_RE.exec(rest);
    if (pair) {
      k += pair[0].length;
      lastAttrEnd = k;
      consumed++;
      while (k < text.length && (text[k] === " " || text[k] === "\t")) k++;
      continue;
    }
    const unclosed = ATTR_UNCLOSED_RE.exec(rest);
    if (unclosed) {
      k += unclosed[0].length;
      lastAttrEnd = k;
      consumed++;
      break;
    }
    if (consumed === 0) {
      const bare = BARE_ATTR_RE.exec(rest);
      if (bare) {
        k += bare[0].length;
        lastAttrEnd = k;
      }
    }
    break;
  }
  return lastAttrEnd;
}

/** Base marker name without leading `+` (nesting prefix) or trailing `*` (closing suffix). */
const baseName = (marker: string): string => {
  let s = marker;
  if (s.startsWith("+")) s = s.slice(1);
  if (s.endsWith("*")) s = s.slice(0, -1);
  return s;
};

/**
 * Extracts spans and diagnostics from a USFM text chunk (either a full file or one block cut at a
 * paragraph/chapter/book marker). `offset` shifts all returned `raw`, `map`, and diagnostic offsets
 * into the containing file's UTF-16 coordinates.
 */
export function extractUsfmBlock(raw: string, offset = 0, _context?: UsfmBlockContext): Extraction {
  const bom = bomLength(raw);
  const src = bom > 0 ? raw.slice(bom) : raw;
  const base = offset + bom;
  if (src.length === 0) return { spans: [], diagnostics: [] };

  const tokens = getTokenizer().tokenize(src, UsfmPreserveWhitespaceMode.All);
  const lineStarts = buildLineStarts(src);
  const tokGuess = (line: number, col: number): number =>
    line >= 1 && line <= lineStarts.length && col >= 1
      ? (lineStarts[line - 1] as number) + (col - 1)
      : -1;

  const spans: Span[] = [];
  const diagnostics: Diagnostic[] = [];

  let role: SpanRole = "prose";
  let units: Unit[] = [];
  let boundary: { raw: number; length: number } | undefined;

  // Active note state (`\f`, `\fe`, `\ef`, `\efe`, `\x`, `\ex`).
  let note:
    | {
        name: string;
        start: number;
        units: Unit[];
        skipping: string | undefined;
        gap: boolean;
        sawCaller: boolean;
        expectCaller: boolean;
      }
    | undefined;

  // Active `\fig` state (caption extracted as its own span).
  let fig:
    | {
        start: number;
        parts: { text: string; at: number }[];
        hasAttrs: boolean;
      }
    | undefined;

  // Active non-prose enclosed span (`\ca`, `\va`, `\vp`, `\rq`, `\ior`, `\cat`).
  let skipSpan: string | undefined;
  let skipLine = false;
  let pendingSpace = false;
  // Unclosed non-stylesheet milestone (`\k-s`, `\zfoo-s`, ...) awaiting its attribute Text token.
  let pendingMilestoneAttrs: { marker: string; start: number } | undefined;
  let cursor = 0;

  const warnUnclosedMilestone = (marker: string, startAt: number, endAt: number) => {
    if (skipLine || skipSpan) return;
    diagnostics.push({
      severity: "warning",
      code: "usfm.unclosed-marker",
      raw: [base + startAt, base + endAt],
      message: `\\${marker} has no closing \\*`,
    });
  };

  const flushPendingMilestone = () => {
    if (!pendingMilestoneAttrs) return;
    const pm = pendingMilestoneAttrs;
    pendingMilestoneAttrs = undefined;
    warnUnclosedMilestone(pm.marker, pm.start, pm.start + pm.marker.length + 1);
  };

  const skipRedundantHorizontalSpace = (text: string, from: number): number => {
    const target = note ? note.units : units;
    const last = target[target.length - 1];
    if (from < text.length && isSpace(text[from]) && (!last || isSpace(last.text))) {
      let k = from;
      while (k < text.length && (text[k] === " " || text[k] === "\t")) k++;
      return k;
    }
    return from;
  };

  const pushUnit = (target: Unit[], text: string, at: number, len = 1, isBoundary = false) => {
    if (isBoundary) {
      target.push({ text, raw: at, rawLength: len });
      return;
    }
    target.push({ text, raw: at, rawLength: len });
  };

  const pushProseChar = (c: string, at: number) => {
    const last = units[units.length - 1];
    if (boundary && last && !isSpace(last.text) && !isSpace(c)) {
      pushUnit(units, " ", boundary.raw, boundary.length, true);
    }
    boundary = undefined;
    pushUnit(units, c === "~" ? "\u00A0" : c, at);
  };

  const flushProse = (as: SpanRole = role) => {
    const trimmed = trimUnits(units);
    if (trimmed.length > 0) {
      const { text, map, raw: r } = spanFromUnits(trimmed);
      spans.push(as === "prose" ? { text, raw: r, map } : { text, raw: r, map, role: as });
    }
    units = [];
    boundary = undefined;
  };

  const closeNote = (endOffset: number, closed: boolean) => {
    if (!note) return;
    const trimmed = trimUnits(note.units);
    if (trimmed.length > 0) {
      const { text, map, raw: r } = spanFromUnits(trimmed);
      spans.push({ text, raw: r, map, role: "note" });
    }
    if (!closed) {
      diagnostics.push({
        severity: "warning",
        code: "usfm.unclosed-note",
        raw: [base + note.start, base + endOffset],
        message: `\\${note.name} has no closing \\${note.name}*; it ends at the next verse, chapter or paragraph marker`,
      });
    }
    note = undefined;
  };

  const closeFig = (endOffset: number, closed: boolean) => {
    if (!fig) return;
    if (!closed) {
      diagnostics.push({
        severity: "warning",
        code: "usfm.unclosed-marker",
        raw: [base + fig.start, base + endOffset],
        message:
          "\\fig has no closing \\fig*; it ends at the next verse, chapter or paragraph marker",
      });
    }
    // Reconstruct raw fig body pieces with exact positions.
    const bodyChars: { c: string; at: number }[] = [];
    for (const part of fig.parts) {
      for (let k = 0; k < part.text.length; k++) {
        bodyChars.push({ c: part.text[k] as string, at: part.at + k });
      }
    }
    const bars: number[] = [];
    for (let k = 0; k < bodyChars.length; k++) {
      if (bodyChars[k]?.c === "|") bars.push(k);
    }
    let a = 0;
    let b = bars[0] ?? bodyChars.length;
    if (!fig.hasAttrs && bars.length >= 5) {
      const bodyStr = bodyChars.map((x) => x.c).join("");
      if (!bodyStr.includes("=")) {
        a = (bars[4] as number) + 1;
        b = bars[5] ?? bodyChars.length;
      }
    }
    flushProse();
    const captionUnits: Unit[] = [];
    for (let k = a; k < b; k++) {
      const ch = bodyChars[k] as { c: string; at: number };
      captionUnits.push({ text: ch.c === "~" ? "\u00A0" : ch.c, raw: base + ch.at, rawLength: 1 });
    }
    const trimmed = trimUnits(captionUnits);
    if (trimmed.length > 0) {
      const { text, map, raw: r } = spanFromUnits(trimmed);
      spans.push({ text, raw: r, map, role: "caption" });
    }
    fig = undefined;
  };

  /** Consumes text characters, skipping optional line breaks `//` when touching whitespace/edge. */
  const consumeProseText = (text: string, start: number) => {
    for (let k = 0; k < text.length; k++) {
      const c = text[k] as string;
      const abs = start + k;
      if (
        c === "/" &&
        text[k + 1] === "/" &&
        (abs === 0 || isSpace(src[abs - 1]) || abs + 2 >= src.length || isSpace(src[abs + 2]))
      ) {
        k++;
        continue;
      }
      pushProseChar(c, base + abs);
    }
  };

  const consumeNoteText = (text: string, start: number) => {
    if (!note) return;
    let k = 0;
    if (note.expectCaller && !note.sawCaller) {
      while (k < text.length && isSpace(text[k])) k++;
      if (k < text.length) {
        while (k < text.length && !isSpace(text[k])) k++;
        note.sawCaller = true;
        note.expectCaller = false;
      }
    }
    if (note.skipping) {
      note.gap = true;
      return;
    }
    for (; k < text.length; k++) {
      const c = text[k] as string;
      const abs = start + k;
      if (
        c === "/" &&
        text[k + 1] === "/" &&
        (abs === 0 || isSpace(src[abs - 1]) || abs + 2 >= src.length || isSpace(src[abs + 2]))
      ) {
        k++;
        note.gap = true;
        continue;
      }
      const prev = note.units[note.units.length - 1];
      if (note.gap && isSpace(c) && prev && isSpace(prev.text)) continue;
      note.units.push({ text: c === "~" ? "\u00A0" : c, raw: base + abs, rawLength: 1 });
      note.gap = false;
    }
  };

  const finishTokenEnd = (endPos: number) => {
    if (endPos > cursor) cursor = endPos;
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] as (typeof tokens)[number];
    const guess = tokGuess(t.lineNumber, t.columnNumber);

    if (t.type === UsfmTokenType.Text) {
      let text = t.text ?? "";
      if (text.length === 0) continue;
      let start = resolveTextOffset(src, text, guess, cursor);
      // `UsfmTokenizer` prepends a synthetic `" "` to an unclosed stylesheet milestone token
      // whenever the raw suffix is non-empty and does not start with `" "` or `"|"` (e.g. `\t`,
      // `\n`, `\r\n`, `\u00a0`). Strip it before resolving offsets so `span.map`, `span.raw`,
      // and diagnostic ranges stay exact against `src`.
      if (!src.startsWith(text, start) && text.charCodeAt(0) === 92) {
        const ms = UNCLOSED_MILESTONE_RE.exec(text);
        if (ms && text[ms[0].length] === " ") {
          const withoutSynthetic = text.slice(0, ms[0].length) + text.slice(ms[0].length + 1);
          if (guess >= 0 && src.startsWith(withoutSynthetic, guess)) {
            text = withoutSynthetic;
            start = guess;
          }
        }
      }
      finishTokenEnd(start + text.length);

      let sliceStart = 0;
      if (pendingSpace) {
        sliceStart = markerSpaceLen(text);
        pendingSpace = false;
      }

      if (skipLine) {
        const nl = text.indexOf("\n", sliceStart);
        const cr = text.indexOf("\r", sliceStart);
        const eol = nl >= 0 && cr >= 0 ? Math.min(nl, cr) : nl >= 0 ? nl : cr >= 0 ? cr : -1;
        if (eol < 0) {
          pendingMilestoneAttrs = undefined;
          continue;
        }
        skipLine = false;
        const afterEol = text[eol] === "\r" && text[eol + 1] === "\n" ? eol + 2 : eol + 1;
        if (afterEol >= text.length) {
          pendingMilestoneAttrs = undefined;
          continue;
        }
        sliceStart = afterEol;
        pendingMilestoneAttrs = undefined;
      }

      if (pendingMilestoneAttrs) {
        const pm = pendingMilestoneAttrs;
        pendingMilestoneAttrs = undefined;
        const attrEnd = skipMilestoneAttrs(text, sliceStart);
        warnUnclosedMilestone(pm.marker, pm.start, start + attrEnd);
        sliceStart = skipRedundantHorizontalSpace(text, attrEnd);
      } else if (!skipSpan && text.charCodeAt(sliceStart) === 92) {
        // `UsfmTokenizer` emits unclosed stylesheet milestones (`\qt-s`, `\qt1-s`, `\ts-s`, ...)
        // as standalone Text tokens starting with `\`; strip the marker and attributes, warn, and
        // keep any prose that follows on the same token.
        const ms = UNCLOSED_MILESTONE_RE.exec(text.slice(sliceStart));
        const prevChar = start + sliceStart > 0 ? src.charCodeAt(start + sliceStart - 1) : -1;
        if (ms && prevChar !== 92) {
          const marker = ms[1] as string;
          const attrEnd = skipMilestoneAttrs(text, sliceStart + ms[0].length);
          warnUnclosedMilestone(marker, start + sliceStart, start + attrEnd);
          sliceStart = skipRedundantHorizontalSpace(text, attrEnd);
        }
      }

      const body = sliceStart > 0 ? text.slice(sliceStart) : text;
      const bodyStart = start + sliceStart;
      if (body.length === 0) continue;

      if (skipSpan) continue;
      if (fig) {
        fig.parts.push({ text: body, at: bodyStart });
        continue;
      }
      if (note) {
        consumeNoteText(body, bodyStart);
        continue;
      }
      consumeProseText(body, bodyStart);
      continue;
    }

    if (t.type === UsfmTokenType.Attribute) {
      pendingSpace = false;
      if (fig) fig.hasAttrs = true;
      continue;
    }

    flushPendingMilestone();

    const rawMarker = t.marker ?? "";
    const tokStart = resolveMarkerOffset(src, rawMarker, guess, cursor);
    const name = baseName(rawMarker);

    if (
      t.type === UsfmTokenType.Milestone ||
      t.type === UsfmTokenType.MilestoneEnd ||
      /-[se]$/.test(name)
    ) {
      pendingSpace = false;
      if (t.type === UsfmTokenType.Unknown) {
        // `UsfmTokenizer` classifies non-stylesheet milestones (`\k-s`, `\zfoo-s`, etc.) as
        // `Unknown` and emits their attribute text and trailing `\*` as separate tokens.
        // Peek only through adjacent Text/Attribute tokens so we stay O(N) and never jump past a
        // paragraph or verse boundary to a stray `\*`.
        let j = i + 1;
        while (j < tokens.length) {
          const next = tokens[j] as (typeof tokens)[number];
          if (next.type === UsfmTokenType.Text || next.type === UsfmTokenType.Attribute) {
            j++;
            continue;
          }
          break;
        }
        const closer = tokens[j];
        if (closer && closer.type === UsfmTokenType.End && closer.marker === "*") {
          if (skipLine) {
            for (let k = i + 1; k < j; k++) {
              const skipped = tokens[k] as (typeof tokens)[number];
              if (
                skipped.type === UsfmTokenType.Text &&
                (skipped.text?.includes("\n") || skipped.text?.includes("\r"))
              ) {
                skipLine = false;
                break;
              }
            }
          }
          const closerGuess = tokGuess(closer.lineNumber, closer.columnNumber);
          const closerStart = resolveMarkerOffset(
            src,
            "*",
            closerGuess,
            tokStart + rawMarker.length + 1,
          );
          finishTokenEnd(closerStart + 2);
          i = j;
          if (note) note.gap = true;
          continue;
        }
        // Unclosed unknown milestone: strip only its marker and attribute section via the
        // following Text token so trailing prose and later paragraphs are preserved.
        finishTokenEnd(tokStart + rawMarker.length + 1);
        pendingMilestoneAttrs = { marker: rawMarker, start: tokStart };
        if (note) note.gap = true;
        continue;
      }
      const afterMarker = tokStart + rawMarker.length + 1;
      const next = tokens[i + 1];
      const nextText = next?.type === UsfmTokenType.Text ? (next.text ?? "") : undefined;
      // `UsfmTokenizer` reports `Milestone`/`MilestoneEnd` whenever the next `\` is `\*`, even
      // when unparsed attributes or prose sit in between (`\qt-s |sid="q" tolu\*`). In that case
      // the following `Text` token starts immediately at `afterMarker` in `src`.
      if (
        next &&
        nextText !== undefined &&
        nextText.length > 0 &&
        tokGuess(next.lineNumber, next.columnNumber) === afterMarker &&
        src.startsWith(nextText, afterMarker)
      ) {
        finishTokenEnd(afterMarker);
        pendingMilestoneAttrs = { marker: rawMarker, start: tokStart };
        if (note) note.gap = true;
        continue;
      }
      const endStar = src.indexOf("\\*", tokStart);
      const endPos = endStar >= 0 ? endStar + 2 : afterMarker;
      if (skipLine) {
        const skipped = src.slice(afterMarker, endPos);
        if (skipped.includes("\n") || skipped.includes("\r")) skipLine = false;
      }
      finishTokenEnd(endPos);
      if (note) note.gap = true;
      continue;
    }

    if (t.type === UsfmTokenType.End) {
      pendingSpace = false;
      const endPos = tokStart + rawMarker.length + 1;
      finishTokenEnd(endPos);
      if (rawMarker === "*") {
        // Stray `\*` (or `\ts\*` closer).
        continue;
      }
      if (fig && name === "fig") {
        closeFig(endPos, true);
        continue;
      }
      if (skipSpan === name) {
        skipSpan = undefined;
        continue;
      }
      if (note) {
        if (name === note.name) {
          closeNote(endPos, true);
        } else if (name === note.skipping) {
          note.skipping = undefined;
          note.gap = true;
        }
        continue;
      }
      continue;
    }

    const isVerse = t.type === UsfmTokenType.Verse || name === "v";
    const isChapter = t.type === UsfmTokenType.Chapter || name === "c";
    const isBook = t.type === UsfmTokenType.Book || name === "id";
    // `\tr` is NOT a block cut (ADR 0005 §2), but it IS a paragraph/row boundary for closing unclosed spans.
    const isParagraphBreak =
      (name === "tr" || isBlockCutMarker(name)) && !rawMarker.startsWith("+");

    // In USFM a line break is ordinary whitespace, so a SKIP_LINE ends at EOL or at the next
    // paragraph, chapter, verse, book, or `\ts` marker while still skipping inline markers inside it.
    if (skipLine) {
      if (isVerse || isChapter || isBook || isParagraphBreak || name === "ts") {
        skipLine = false;
      } else {
        pendingSpace = false;
        finishTokenEnd(tokStart + rawMarker.length + 1);
        continue;
      }
    }

    // Inside a note or figure, `\v`, `\c`, `\id`, or any paragraph marker closes it as unclosed.
    if (note && (isVerse || isChapter || isBook || isParagraphBreak)) {
      closeNote(tokStart, false);
    }
    if (fig && (isVerse || isChapter || isBook || isParagraphBreak)) {
      closeFig(tokStart, false);
    }
    if (skipSpan && (isVerse || isChapter || isBook || isParagraphBreak)) {
      skipSpan = undefined;
    }

    // `\ts` milestone (not in usfm.sty): acts as a paragraph break.
    if (name === "ts") {
      pendingSpace = false;
      flushProse();
      role = "prose";
      finishTokenEnd(tokStart + rawMarker.length + 1);
      continue;
    }

    if (isVerse || isChapter) {
      pendingSpace = true;
      let endPos = tokStart + rawMarker.length + 1;
      if (t.data) {
        // Advance past the verse/chapter number (`\v 1-2` / `\c 3`).
        const dataAt = src.indexOf(t.data, endPos);
        if (dataAt >= endPos && dataAt <= endPos + 4) endPos = dataAt + t.data.length;
      }
      // Include one trailing space after `\v 1` for verse-boundary mapping (`\v 2 `).
      const afterSpace = isSpace(src[endPos]) ? 1 : 0;
      if (isChapter) {
        flushProse();
        role = "prose";
      } else {
        boundary = { raw: base + tokStart, length: endPos - tokStart + afterSpace };
      }
      finishTokenEnd(endPos);
      continue;
    }

    if (SKIP_LINE.has(name)) {
      flushProse();
      role = "prose";
      skipLine = true;
      pendingSpace = false;
      finishTokenEnd(tokStart + rawMarker.length + 1);
      continue;
    }

    if (name === "fig") {
      pendingSpace = true;
      fig = { start: tokStart, parts: [], hasAttrs: false };
      finishTokenEnd(tokStart + rawMarker.length + 1);
      continue;
    }

    if (isNoteMarker(name)) {
      pendingSpace = true;
      const caller = t.data ?? "";
      note = {
        name,
        start: tokStart,
        units: [],
        skipping: undefined,
        gap: false,
        sawCaller: caller.length > 0,
        expectCaller: caller.length === 0,
      };
      let endPos = tokStart + rawMarker.length + 1;
      if (caller.length > 0) {
        const at = src.indexOf(caller, endPos);
        if (at >= endPos && at <= endPos + 4) endPos = at + caller.length;
      }
      finishTokenEnd(endPos);
      continue;
    }

    if (note) {
      pendingSpace = true;
      note.expectCaller = false;
      if (NOTE_REFERENCE_MARKERS.has(name) || isSkipSpan(name)) {
        note.skipping = name;
      } else {
        note.skipping = undefined;
      }
      note.gap = true;
      finishTokenEnd(tokStart + rawMarker.length + 1);
      continue;
    }

    if (isSkipSpan(name)) {
      pendingSpace = true;
      skipSpan = name;
      finishTokenEnd(tokStart + rawMarker.length + 1);
      continue;
    }

    if (isCharacter(name) || rawMarker.startsWith("+")) {
      pendingSpace = true;
      finishTokenEnd(tokStart + rawMarker.length + 1);
      continue;
    }

    if (t.type === UsfmTokenType.Unknown && !isParagraphBreak) {
      // Unknown marker (e.g., `\xyz ... \xyz*`): keep its text inline.
      pendingSpace = true;
      finishTokenEnd(tokStart + rawMarker.length + 1);
      continue;
    }

    // Paragraph-level break marker (`\p`, `\q1`, `\s1`, `\h`, `\toc1`, `\cl`, `\lit`, ...).
    pendingSpace = true;
    flushProse();
    role = LABEL_SPAN.has(name) ? "label" : "prose";
    finishTokenEnd(tokStart + rawMarker.length + 1);
  }

  flushPendingMilestone();
  if (note) closeNote(src.length, false);
  if (fig) closeFig(src.length, false);
  flushProse();

  spans.sort((x, y) => x.raw[0] - y.raw[0] || y.raw[1] - x.raw[1]);
  return { spans, diagnostics };
}

export const usfmExtractor: Extractor = {
  id: "usfm",
  kinds: ["usfm", "sfm"],
  extract(raw) {
    return extractUsfmBlock(raw, 0);
  },
};
