/**
 * USFM marker categories for the extractor.
 *
 * Marker names and their types (`char`, `note`) come from `usfm-markers.generated.ts`, generated
 * from the vendored paranext/usfm-tools `markers-3.1.json` (MIT; see THIRD-PARTY-NOTICES.md and
 * `vendor/usfm-tools/PROVENANCE.json`). That file has no "non-prose" or "nonpublishable" notion,
 * so the tables below are vern's own policy on top of it: prose is what a checker should read, so
 * some markers that carry references, labels, metadata or figures are dropped.
 */
import { CHAR_MARKERS, NOTE_TYPE_MARKERS } from "./usfm-markers.generated.ts";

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

/**
 * Numbered table-cell families, which markers-3.1.json does not list (it has only `table` and `tr`):
 * `th1..12`, `tc1..12`, `thr`, `tcr`, `thc`, `tcc` (vern-owned).
 */
const TABLE_CELL = /^(?:th|thr|thc|tc|tcr|tcc)\d+$/;

/**
 * Character markers in USFM 3.0 files that markers-3.1.json no longer lists (vern-owned): without
 * them a note would end early at `\xtSee` or `\fs` and leak its text into prose.
 */
const CHARACTER_30 = ["xtSee", "xtSeeAlso", "fs", "wr"];

export const LABEL_SPAN = new Set(["h", "toc1", "toc2", "cl"]);
export const NOTE_MARKERS = new Set(NOTE_TYPE_MARKERS);
export const NOTE_REFERENCE_MARKERS = new Set(NOTE_REFERENCE);
export const SKIP_LINE = new Set([...METADATA_LINES, ...LABEL_LINES]);
/** `\fig` is handled apart: only its caption is kept. */
export const SKIP_SPAN = new Set([...NOTE_TYPE_MARKERS, ...NON_PROSE_CHARACTER]);
const CHAR = new Set(
  [...CHAR_MARKERS, ...CHARACTER_30].filter((m) => !NON_PROSE_CHARACTER.includes(m)),
);

/** Character markers whose text stays in the paragraph (custom `\z...` markers included). */
export const isCharacter = (name: string): boolean =>
  CHAR.has(name) || TABLE_CELL.test(name) || name.startsWith("z");
