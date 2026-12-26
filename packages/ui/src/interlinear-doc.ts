import type { WordAnalysis } from "@vern/engine";
import type { WsInfo } from "@vern/fieldworks/types";
import { glossTiersOf, type Headwords, interlinearModels } from "./interlinear.ts";
import type {
  InterlinearGlossesPayload,
  InterlinearReading,
  InterlinearSpan,
  InterlinearWordState,
} from "./protocol.ts";

/** State tracked by a webview to apply streamed gloss batches without accepting stale generations. */
export interface GlossBufferState {
  generation: number;
  version: number;
  glosses: Readonly<Record<string, InterlinearWordState>>;
}

/**
 * Applies an incoming `interlinear.glosses` push while discarding stale generations and stale
 * document versions. A `reset` push replaces prior entries even when the project name is unchanged.
 */
export function applyGlossesPayload(
  current: GlossBufferState,
  payload: InterlinearGlossesPayload,
): GlossBufferState {
  if (payload.generation < current.generation) return current;
  if (payload.reset) {
    return {
      generation: payload.generation,
      version: current.version,
      glosses: { ...payload.entries },
    };
  }
  if (payload.version !== current.version) {
    return payload.generation > current.generation
      ? { generation: payload.generation, version: current.version, glosses: {} }
      : current;
  }
  return {
    generation: payload.generation,
    version: current.version,
    glosses:
      payload.generation > current.generation
        ? { ...payload.entries }
        : { ...current.glosses, ...payload.entries },
  };
}

/** Stable lookup key for one `(project, lang, word)` entry in the interlinear gloss map. */
export function wordKey(project: string, lang: string | undefined, word: string): string {
  return `${project}\u0000${lang ?? ""}\u0000${word}`;
}

/**
 * Projects a PanGloss `WordAnalysis` into interlinear readings by reusing `interlinearModels` and
 * `glossTiersOf` from `interlinear.ts`. Returns `unknown` when PanGloss produced no morpheme rows.
 */
export function wordStateFromAnalysis(
  analysis: WordAnalysis,
  ws: readonly WsInfo[],
  headwords: Headwords = {},
): InterlinearWordState {
  if (analysis.analyses.length === 0) {
    return { state: "unknown", readings: [] };
  }
  const models = interlinearModels(analysis, ws, headwords);
  const readings: InterlinearReading[] = [];
  const seen = new Set<string>();
  for (const model of models) {
    const tiers = glossTiersOf(model);
    if (!tiers) continue;
    const dedupeKey = `${tiers.mb}\u0000${tiers.ge}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const hasGram = tiers.ps.split("-").some((p) => p !== "?" && p !== "");
    readings.push({
      morph: tiers.mb,
      gloss: tiers.ge,
      ...(hasGram ? { gram: tiers.ps } : {}),
      ...(model.guessed ? { guessed: true } : {}),
    });
  }
  if (readings.length === 0) {
    return { state: "unknown", readings: [] };
  }
  return { state: "parsed", readings };
}

export type RawTokenKind = "text" | "marker" | "number" | "footnote";

export interface RawToken {
  kind: RawTokenKind;
  text: string;
  start: number;
  end: number;
}

export type LineToken =
  | { kind: "raw"; tokens: readonly RawToken[]; start: number; end: number; text: string }
  | { kind: "word"; span: InterlinearSpan };

export interface InterlinearLine {
  line: number;
  start: number;
  end: number;
  text: string;
  tokens: readonly LineToken[];
}

const USFM_MARKER_RE = /\\[a-zA-Z][a-zA-Z0-9+-]*\*?/g;
const NUMBER_MARKER_SET = new Set(["\\v", "\\c"]);
const NOTE_OPEN_SET = new Set(["\\f", "\\x", "\\fe"]);
const NOTE_CLOSE_SET = new Set(["\\f*", "\\x*", "\\fe*"]);

/**
 * Display-only USFM syntax highlighter for non-word raw segments (markers, chapter/verse numbers,
 * footnote/cross-ref delimiters). Never segments words or interprets morphology.
 */
export function tokenizeRawSegment(text: string, baseOffset = 0): RawToken[] {
  if (text.length === 0) return [];
  const tokens: RawToken[] = [];
  let pos = 0;
  let expectNumber = false;
  let inFootnote = false;

  const push = (kind: RawTokenKind, start: number, end: number) => {
    if (end <= start) return;
    tokens.push({
      kind,
      text: text.slice(start, end),
      start: baseOffset + start,
      end: baseOffset + end,
    });
  };

  USFM_MARKER_RE.lastIndex = 0;
  let match: RegExpExecArray | null = USFM_MARKER_RE.exec(text);
  while (match !== null) {
    const mStart = match.index;
    const mText = match[0];
    const mEnd = mStart + mText.length;

    if (mStart > pos) {
      if (expectNumber) {
        const between = text.slice(pos, mStart);
        const numMatch = /^(\s*)(\d+(?:-\d+)?[a-z]?)/.exec(between);
        if (numMatch) {
          const wsLen = numMatch[1]?.length ?? 0;
          const numLen = numMatch[2]?.length ?? 0;
          push("text", pos, pos + wsLen);
          push("number", pos + wsLen, pos + wsLen + numLen);
          push(inFootnote ? "footnote" : "text", pos + wsLen + numLen, mStart);
        } else {
          push(inFootnote ? "footnote" : "text", pos, mStart);
        }
        expectNumber = false;
      } else {
        push(inFootnote ? "footnote" : "text", pos, mStart);
      }
    }

    if (NOTE_OPEN_SET.has(mText)) {
      inFootnote = true;
      push("footnote", mStart, mEnd);
    } else if (NOTE_CLOSE_SET.has(mText)) {
      push("footnote", mStart, mEnd);
      inFootnote = false;
    } else {
      push(inFootnote ? "footnote" : "marker", mStart, mEnd);
      expectNumber = !inFootnote && NUMBER_MARKER_SET.has(mText);
    }

    pos = mEnd;
    match = USFM_MARKER_RE.exec(text);
  }

  if (pos < text.length) {
    if (expectNumber) {
      const rest = text.slice(pos);
      const numMatch = /^(\s*)(\d+(?:-\d+)?[a-z]?)/.exec(rest);
      if (numMatch) {
        const wsLen = numMatch[1]?.length ?? 0;
        const numLen = numMatch[2]?.length ?? 0;
        push("text", pos, pos + wsLen);
        push("number", pos + wsLen, pos + wsLen + numLen);
        push(inFootnote ? "footnote" : "text", pos + wsLen + numLen, text.length);
      } else {
        push(inFootnote ? "footnote" : "text", pos, text.length);
      }
    } else {
      push(inFootnote ? "footnote" : "text", pos, text.length);
    }
  }

  return tokens;
}

/**
 * Splits `text` into line records preserving exact UTF-16 `[start, end)` offsets and interleaves
 * routed vernacular word spans with syntax-colored raw text chunks.
 */
export function buildInterlinearLines(
  text: string,
  spans: readonly InterlinearSpan[],
): InterlinearLine[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const lines: InterlinearLine[] = [];
  let lineStart = 0;
  let lineIndex = 0;
  let spanIdx = 0;

  while (lineStart <= text.length) {
    const lf = text.indexOf("\n", lineStart);
    const rawEnd = lf === -1 ? text.length : lf;
    const lineEnd = rawEnd > lineStart && text.charCodeAt(rawEnd - 1) === 13 ? rawEnd - 1 : rawEnd;
    const lineText = text.slice(lineStart, lineEnd);

    const tokens: LineToken[] = [];
    let cursor = lineStart;

    while (spanIdx < sorted.length && (sorted[spanIdx]?.end ?? 0) <= lineStart) {
      spanIdx++;
    }

    let j = spanIdx;
    while (j < sorted.length) {
      const s = sorted[j] as InterlinearSpan;
      if (s.start >= lineEnd) break;
      const clippedStart = Math.max(s.start, lineStart);
      const clippedEnd = Math.min(s.end, lineEnd);
      if (clippedStart < cursor || clippedEnd <= clippedStart) {
        j++;
        continue;
      }
      if (clippedStart > cursor) {
        const raw = text.slice(cursor, clippedStart);
        tokens.push({
          kind: "raw",
          start: cursor,
          end: clippedStart,
          text: raw,
          tokens: tokenizeRawSegment(raw, cursor),
        });
      }
      tokens.push({ kind: "word", span: s });
      cursor = clippedEnd;
      j++;
    }

    if (cursor < lineEnd) {
      const raw = text.slice(cursor, lineEnd);
      tokens.push({
        kind: "raw",
        start: cursor,
        end: lineEnd,
        text: raw,
        tokens: tokenizeRawSegment(raw, cursor),
      });
    }

    lines.push({
      line: lineIndex,
      start: lineStart,
      end: lineEnd,
      text: lineText,
      tokens,
    });

    if (lf === -1) break;
    lineStart = lf + 1;
    lineIndex++;
  }

  return lines;
}

export interface GlossDisplayToken {
  kind: "tag" | "stem" | "sep";
  text: string;
}

const UPPER_TAG_RE = /^[A-Z0-9]+(?:[.:_][A-Z0-9]+)*$/;
const LOWER_LETTER_RE = /[a-z]/;
const UPPER_OR_DIGIT_RE = /[A-Z0-9]/;

function isLeipzigTag(part: string): boolean {
  if (part.length === 0) return false;
  if (UPPER_TAG_RE.test(part)) return true;
  return !LOWER_LETTER_RE.test(part) && UPPER_OR_DIGIT_RE.test(part);
}

/**
 * Splits a Leipzig gloss string into grammatical tag, lexical stem, and separator tokens for subtle
 * display styling. Keeps compound all-caps tags such as `SM.3SG.1` intact.
 */
export function splitGlossTokens(gloss: string): GlossDisplayToken[] {
  if (gloss.length === 0) return [];
  const out: GlossDisplayToken[] = [];
  const parts = gloss.split(/([-=])/);
  for (const part of parts) {
    if (part === "") continue;
    if (part === "-" || part === "=") {
      out.push({ kind: "sep", text: part });
      continue;
    }
    if (isLeipzigTag(part)) {
      out.push({ kind: "tag", text: part });
      continue;
    }
    if (part.includes(".") && part.split(".").some((sub) => isLeipzigTag(sub))) {
      const subs = part.split(".");
      for (let i = 0; i < subs.length; i++) {
        if (i > 0) out.push({ kind: "sep", text: "." });
        const sub = subs[i] ?? "";
        if (sub === "") continue;
        out.push({ kind: isLeipzigTag(sub) ? "tag" : "stem", text: sub });
      }
      continue;
    }
    out.push({ kind: "stem", text: part });
  }
  return out;
}
