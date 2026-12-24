/**
 * USFM marker classification backed by `@sillsdev/machine/corpora`'s `UsfmStylesheet`
 * (`usfm.sty` + `usfm_sb.sty`). Vern keeps only its prose-selection policy sets on top of the
 * stylesheet: which markers are non-prose references, metadata, labels, or figures.
 */
import { UsfmStylesheet, UsfmStyleType } from "@sillsdev/machine/corpora";

/** Shared stylesheet combining standard USFM 3 and Study Bible marker definitions (loaded on first USFM use). */
let cachedStylesheet: UsfmStylesheet | undefined;
export function getUsfmStylesheet(): UsfmStylesheet {
  if (!cachedStylesheet) {
    cachedStylesheet = new UsfmStylesheet("usfm.sty", "usfm_sb.sty");
  }
  return cachedStylesheet;
}

/** File and publication metadata (vern policy): dropped to end of line. */
const METADATA_LINES = ["id", "usfm", "ide", "rem", "sts", "restore", "periph", "pubinfo"];

/**
 * Abbreviation, alternate-label and reference lines: dropped to end of line (vern policy). `h`, `toc1`,
 * `toc2` and `cl` are extracted as their own spans, and `\fig` captions too (lead decision on #24).
 */
const LABEL_LINES = [
  "toc3", "toca1", "toca2", "toca3", "cp", "ib", "ie", "r", "mr", "sr", "esbe",
]; // biome-ignore format: a table

/**
 * Inside a note, these character markers hold references, verse numbers or caller marks, not words:
 * the text up to the next marker is dropped (vern policy). Everything else in a note is its body.
 */
const NOTE_REFERENCE = [
  "fr", "fv", "fm", "efm", "xo", "xop", "xt", "xot", "xnt", "xdc", "xtSee", "xtSeeAlso",
]; // biome-ignore format: a table

/**
 * `char` markers that hold references, note categories or figures, not prose (vern policy): the
 * span is dropped with its content. `cat` is the 3.1 category tag of a note.
 */
const NON_PROSE_CHARACTER = ["ca", "va", "vp", "rq", "ior", "cat"];

/** Numbered table-cell families beyond the `1-5` ranges in `usfm.sty` (vern policy). */
const TABLE_CELL = /^(?:th|thr|thc|tc|tcr|tcc)\d+$/;

/**
 * USFM 3.1 markers absent from `@sillsdev/machine` 3.0.3's bundled `usfm.sty` + `usfm_sb.sty`:
 * `efm` (study-note marker) and `efe` (study-note endnote).
 */
const EXTRA_CHAR_MARKERS = new Set(["efm"]);
const EXTRA_NOTE_MARKERS = new Set(["efe"]);

export const LABEL_SPAN = new Set(["h", "toc1", "toc2", "cl"]);
export const NOTE_REFERENCE_MARKERS = new Set(NOTE_REFERENCE);
export const SKIP_LINE = new Set([...METADATA_LINES, ...LABEL_LINES]);
export const NON_PROSE_CHAR_MARKERS = new Set(NON_PROSE_CHARACTER);

/** Note markers (`\f`, `\fe`, `\ef`, `\efe`, `\x`, `\ex`, etc.) per the machine.js stylesheet. */
export const isNoteMarker = (name: string): boolean =>
  getUsfmStylesheet().getTag(name).styleType === UsfmStyleType.Note || EXTRA_NOTE_MARKERS.has(name);

/** Enclosed non-prose spans (`\ca`, `\va`, `\vp`, `\rq`, `\ior`, `\cat`, and note markers). */
export const isSkipSpan = (name: string): boolean =>
  NON_PROSE_CHAR_MARKERS.has(name) || isNoteMarker(name);

/** Character markers whose text stays in the paragraph (custom `\z...` markers included). */
export const isCharacter = (name: string): boolean => {
  if (NON_PROSE_CHAR_MARKERS.has(name) || name === "v") return false;
  if (EXTRA_CHAR_MARKERS.has(name) || TABLE_CELL.test(name) || name.startsWith("z")) return true;
  return getUsfmStylesheet().getTag(name).styleType === UsfmStyleType.Character;
};

/**
 * Whether `name` starts a USFM block (ADR 0005 §2): markers classified by SIL Machine's stylesheet
 * as paragraph, chapter (`\c`), or book (`\id`) markers — never `\tr` or `\v`.
 */
export const isBlockCutMarker = (name: string): boolean => {
  if (name === "tr" || name === "v") return false;
  if (name === "id" || name === "c") return true;
  return getUsfmStylesheet().getTag(name).styleType === UsfmStyleType.Paragraph;
};
