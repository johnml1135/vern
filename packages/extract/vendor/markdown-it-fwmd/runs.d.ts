export { canCutBefore, canSkipFindCuts, type CutAnswer, type LineAt } from './cut.js';
import type { Diagnostic } from './check.js';
import { WsProps } from './ws.js';
import { type OpenItem } from './positions.js';
export type { OpenItem } from './positions.js';
export type { Diagnostic } from './check.js';
export type RunKind = 'prose' | 'tx' | 'mb' | 'lc' | 'ge' | 'ps' | 'wg' | 'wc' | 'ft' | 'lt' | 'nt';
export interface Run {
    /** The text, with entities and escapes decoded. A line break is `\n`. */
    text: string;
    /** UTF-16 offsets in the file of the first placed character and just past the last; -1 when none is placed. */
    from: number;
    to: number;
    /**
     * `[textIndex, sourceFrom, textLength, sourceLength]`, in text order, covering all of `text`. Where the two
     * lengths are equal, each character of the stretch maps to the source character at the same distance. Where they
     * differ (an entity, a CRLF line break), the whole stretch of text stands for the whole stretch of source.
     * `sourceFrom` -1 (and `sourceLength` 0): the position of these characters is not known.
     */
    map: readonly (readonly [number, number, number, number])[];
    /** The `lang` the renderer would give this text; absent: no declared language. */
    lang?: string;
    /** `prose`, or the gloss tier. */
    kind: RunKind;
    /**
     * Runs next to each other with the same group may join into words; a change of group breaks them (another block,
     * cell or tier line, or code, HTML, a picture or a bare URL between). The value is the source offset of the
     * group's first character, so it is the same however the document is cut.
     */
    group: number;
}
export interface SourceRange {
    /** UTF-16 offsets in the file of the source that writes the stretch of text. */
    from: number;
    to: number;
    /**
     * Whether writing other text over `from`..`to` changes only those characters. False when the range also holds
     * markup or line prefixes (`ki**tap**lar`), or when the stretch cuts a character, an entity or a CRLF in two.
     */
    replaceable: boolean;
}
/**
 * The source of `run.text.slice(from, to)`, such as a word found in the run. An entity or an escape counts whole.
 * Null when the stretch is empty or not in the text, or holds a character whose position is not known.
 */
export declare function sourceRange(run: Pick<Run, 'map' | 'text'>, from: number, to: number): SourceRange | null;
export interface DocContext {
    /** Whether FWMD syntax is read. */
    fwmd: boolean;
    /** `fwmd:` in the front matter, as written. */
    version?: string;
    vernacular?: string;
    analysis?: string;
    /** `writing-systems:` in the front matter, keys as written. The context can be given to resolveWritingSystem(). */
    'writing-systems'?: {
        [tag: string]: WsProps;
    };
    /** Offset where the body starts: after the front matter and any byte order mark. */
    bodyStart: number;
}
/** A `:::` div that is open: the length of its fence and the language of its text. */
export interface OpenDiv {
    fence: number;
    lang?: string;
}
/** The open divs, outermost first. Plain data: it can be stored, hashed and posted to a worker. */
export type DivStack = readonly OpenDiv[];
/** A fenced code block that is open. */
export interface FenceState {
    char: '`' | '~';
    length: number;
}
/**
 * What a piece that starts at a cut of findCuts() is inside of, besides divs: a list, with the items around its
 * first line, or a table, with its number of columns; and the language of that list or table. Plain data: compare
 * two with JSON.stringify.
 */
export type Inside = {
    list: readonly OpenItem[];
    table?: undefined;
    lang?: string;
} | {
    table: number;
    list?: undefined;
    lang?: string;
};
/** A place where a piece may start: what readBlock() takes as `offset`, `line`, `divs` and `inside`. */
export interface Cut {
    offset: number;
    line: number;
    divs: DivStack;
    inside?: Inside;
}
export interface BlockAt {
    context: DocContext;
    /** UTF-16 offset of the block in the file, a byte order mark counted. */
    offset: number;
    /** The divs open where the block starts, from advanceDivs(). */
    divs?: DivStack;
    /** The `inside` of the cut from findCuts() where the block starts. */
    inside?: Inside;
    /** The labels of the link reference and footnote definitions of the whole document, from readDefinitions(). */
    definitions?: readonly string[];
    /** 1-based line of the file where the block starts, for the lines of the diagnostics. Default 1. */
    line?: number;
}
/** Where a piece starts, for advanceDivs() and readDefinitions(). */
export interface PieceStart {
    context: DocContext;
    /** UTF-16 offset of the piece in the file, a byte order mark counted: 0 is the start of the file. */
    offset: number;
    /** The divs open where the piece starts. */
    divs?: DivStack;
    /** The `inside` of the cut from findCuts() where the piece starts. */
    inside?: Inside;
}
export interface ReadResult {
    runs: Run[];
    /**
     * The findings of check() for this piece. `line` counts from `at.line`. Left out: the rules that need the whole
     * document (duplicate ids, unknown references, empty example groups); front matter rules are given with the
     * piece that holds the front matter.
     */
    diagnostics: Diagnostic[];
}
/**
 * Reads the front matter. `head` is the start of the file, with all of its front matter. `fwmd` turns FWMD syntax
 * on or off; `'marker'` turns it on only for `fwmd: 1`. The default is `true`, as the plugin reads.
 */
export declare function readContext(head: string, options?: {
    fwmd?: boolean | 'marker';
}): DocContext;
/**
 * A label as it is matched: the same key for a definition and a reference. A footnote's label starts with `^`, and
 * its composed and decomposed letters are the same.
 */
export declare function normalizeLabel(label: string): string;
/** Whether a line opens a gloss fence. A fence of any other kind gives no runs. */
export declare function isGlossFenceLine(line: string): boolean;
/**
 * The labels of the link reference and footnote definitions in a piece, normalized (a footnote's starts with `^`):
 * collected from all pieces, they are `definitions` for readBlock().
 */
export declare function readDefinitions(block: string, at: PieceStart & {
    fence?: FenceState;
}): string[];
/**
 * The divs and code fence open after `block`, given where it starts and what was open there. `block` ends where a
 * caller may cut (see the README), or inside a fenced code block, which is then returned as `fence`: do not start a
 * piece for readBlock() at the next line, but pass `fence` back with it.
 */
export declare function advanceDivs(block: string, at: PieceStart & {
    fence?: FenceState;
}): {
    divs: DivStack;
    fence?: FenceState;
};
/**
 * The places inside `block` where a piece may start, in order, also inside long lists and tables, where
 * canCutBefore() says no. `block` runs from a cut (`at`, or the start of the file) to the end of the file, or to any line end. The
 * first line and the last are never offered. `null`: what `at` says the block is inside of no longer holds, so
 * start further back.
 */
export declare function findCuts(block: string, at: PieceStart & {
    line?: number;
}): Cut[] | null;
/**
 * The cuts of `nextText` at `at`, reusing `prevCuts` when it is non-null and empty and the edit from `prevText` to
 * `nextText` cannot introduce a cut under markdown-it-fwmd's block rules (see `canSkipFindCuts()`). When `prevCuts`
 * is `null` or non-empty, delegates directly to `findCuts(nextText, at)`.
 *
 * `prevText` and `prevCuts` must come from the same `at` (same `context`, `offset`, `line`, `divs`, and `inside`).
 */
export declare function updateCuts(prevText: string, prevCuts: readonly Cut[] | null, nextText: string, at: PieceStart & {
    line?: number;
}): Cut[] | null;
/**
 * readBlock() a step at a time: it yields after finding the block structure, between paragraphs, list items and
 * table cells, and between the passes over the whole piece, so a caller can spread the work over time slices. The result is the value the generator returns.
 */
export declare function readBlockSteps(block: string, at: BlockAt): Generator<void, ReadResult, void>;
/**
 * The runs and findings of a piece of a document: the whole file (offset 0), or a piece cut where the README of
 * markdown-it-fwmd says a caller may cut.
 */
export declare function readBlock(block: string, at: BlockAt): ReadResult;
export { matchWritingSystem, type WsMatch, type WsMatchReason } from './ws.js';
import type MarkdownIt from 'markdown-it';
export declare function fwmdSyntax(md: MarkdownIt): void;
