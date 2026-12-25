import type MarkdownIt from 'markdown-it';
type Token = ReturnType<MarkdownIt['parse']>[number];
/** A list item around a cut: its marker (`-`, `+`, `*`, `.` or `)`) and the columns of the marker and of its text. */
export interface OpenItem {
    marker: string;
    indent: number;
    content: number;
}
/** Source line text and its UTF-16 offset in the file (or block). */
export interface LineEntry {
    text: string;
    start: number;
}
/** Metadata attached to table cell `inline` tokens by `trackPositions()`. */
export interface TableCellMeta {
    /** 0-based line index of the table row in the parsed source. */
    row: number;
    /** Column offset in that line where the row starts, after container markers. */
    from: number;
    /** 0-based cell index within the row. */
    cell: number;
}
/** A `[start, end]` range in inline `token.content` (or `state.src`). */
export type SpanRange = [number, number];
export interface Tracked extends Token {
    at?: number;
    start?: number;
    end?: number;
    labelEnd?: number;
    dest?: SpanRange;
    seg?: number[];
    lost?: boolean;
}
/** Extracts `[start, end]` source offsets of a slice `content[from..to)` from a segment triple list. */
export declare function sliceSegments(seg: number[], from: number, to: number): number[];
export declare function trackBlockRows(md: MarkdownIt): void;
/** Makes `md`'s inline and block parsers record source positions on their tokens. Use it on a parser of its own. */
export declare function trackPositions(md: MarkdownIt): void;
/** Marks the text tokens whose segments do not add up. Call it on the children of an inline token once parsed. */
export declare function checkSegments(children: Tracked[]): void;
export declare const same: (content: string, source: string) => boolean;
/**
 * Fills `where[from..]` with the file offsets of one content line. The line is the end of its source line (markdown-it
 * removes only indentation and container markers before it, and trims spaces after it).
 */
export declare function alignLine(where: Int32Array, from: number, content: string, line: LineEntry | undefined): void;
/** The file offset of each character of a paragraph or heading: `first` is the line its content starts on. */
export declare function placeLines(content: string, lines: readonly LineEntry[], first: number, atx: boolean): Int32Array;
/**
 * The cells of a table row, as markdown-it's table rule splits and trims them (rules_block/table.mjs), with the
 * column of each character. `from` is where the row starts, after the container markers.
 */
export declare function cellsOf(text: string, from: number): {
    text: string;
    at: number[];
}[];
export {};
