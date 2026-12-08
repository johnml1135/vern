/**
 * USFM marker categories for the extractor.
 *
 * Derived by hand from `usfm.sty` v3.0.11 (ubsicap/usfm, `sty/usfm.sty`): `\StyleType` gives the
 * Paragraph / Character / Note split and `\TextProperties nonpublishable` gives NONPUBLISHABLE.
 * Not vendored and not generated: the ubsicap/usfm repository carries no LICENSE file (GitHub
 * reports none), so the licence is unclear; this table lists marker names and categories only.
 * Cross-checked against usfm-js `USFM_PROPERTIES` (src/js/USFM.js), which has entries for the
 * same notes and references (`f fe ef ex x fig ca va vp ior rq`). usfm.sty predates `ef`, `ex`,
 * `efe`, `cat` and `esbe` (USFM 3.1); they are added here. Research: vern-notes/research-extractor-prior-art.md.
 *
 * Policy on top of the sty (vern, not from the sty): prose is what a checker should read, so some
 * publishable markers still carry reference, label or figure content and are dropped.
 */

/** `\TextProperties` includes `nonpublishable` (usfm.sty): file and publication metadata. */
const NONPUBLISHABLE = ["id", "usfm", "ide", "rem", "sts", "restore", "periph", "pubinfo"];

/**
 * Abbreviation, alternate-label and reference lines: dropped to end of line (vern policy). `h`, `toc1`,
 * `toc2` and `cl` are extracted as their own spans, and `\fig` captions too (lead decision on #24).
 */
const LABEL_LINES = [
  "toc3", "toca1", "toca2", "toca3", "cp", "ib", "ie", "r", "mr", "sr", "cat", "esbe",
]; // biome-ignore format: a table

/** `\StyleType Note` (usfm.sty: f fe x) plus USFM 3.1 `ef ex efe`: dropped to the closing marker. */
const NOTES = ["f", "fe", "x", "ef", "ex", "efe"];

/**
 * Inside a note, these character markers hold references, verse numbers or caller marks, not words:
 * the text up to the next marker is dropped (vern policy). Everything else in a note is its body.
 */
const NOTE_REFERENCE = [
  "fr", "fv", "fm", "xo", "xop", "xt", "xot", "xnt", "xdc", "xtSee", "xtSeeAlso",
]; // biome-ignore format: a table

/** `\StyleType Character` markers that hold references or figures, not prose (vern policy). */
const NON_PROSE_CHARACTER = ["ca", "va", "vp", "rq", "ior"];

/** `\StyleType Character` in usfm.sty minus the dropped ones above; the text stays in its paragraph. */
const CHARACTER = [
  "iqt", "qs", "qac", "litl", "lik", "liv", "fr", "ft", "fk", "fq", "fqa", "fl", "fw", "fp", "fv",
  "fdc", "fm", "fs", "xo", "xop", "xt", "xta", "xk", "xq", "xot", "xnt", "xdc", "xtSee",
  "xtSeeAlso", "qt", "nd", "tl", "dc", "bk", "sig", "pn", "png", "addpn", "wj", "k", "sls", "ord",
  "add", "no", "it", "bd", "bdit", "em", "sc", "sup", "jmp", "pro", "rb", "w", "wh", "wg", "wa",
  "wr", "ndx",
]; // biome-ignore format: a table
/** Numbered character families: `th1..12`, `tc1..12`, `thr`, `tcr`, `thc`, `tcc`, `liv1..5`. */
const NUMBERED_CHARACTER = /^(?:th|thr|thc|tc|tcr|tcc|liv)\d+$/;

export const LABEL_SPAN = new Set(["h", "toc1", "toc2", "cl"]);
export const NOTE_MARKERS = new Set(NOTES);
export const NOTE_REFERENCE_MARKERS = new Set(NOTE_REFERENCE);
export const SKIP_LINE = new Set([...NONPUBLISHABLE, ...LABEL_LINES]);
/** `\fig` is handled apart: only its caption is kept. */
export const SKIP_SPAN = new Set([...NOTES, ...NON_PROSE_CHARACTER]);
const CHAR = new Set(CHARACTER);

/** Character markers whose text stays in the paragraph (custom `\z...` markers included). */
export const isCharacter = (name: string): boolean =>
  CHAR.has(name) || NUMBERED_CHARACTER.test(name) || name.startsWith("z");
