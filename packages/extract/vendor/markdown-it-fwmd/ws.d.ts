import { Meta } from './yaml.js';
export interface WsProps {
    name?: string;
    font?: string;
    direction?: string;
    keyboard?: string;
}
export interface KeyboardRef {
    kind: 'keyman' | 'system';
    id: string;
}
export interface ResolvedWs {
    tag: string;
    name?: string;
    font?: string;
    direction?: 'ltr' | 'rtl';
    /** The front matter value as written. */
    keyboard?: string;
    /** keyboard parsed (spec R-L1-16): `keyman:<id>` or `system:<layout>`; absent when keyboard is absent or not in that format. */
    keyboardRef?: KeyboardRef;
}
/** Parses a keyboard value: `keyman:<id>` (id is [a-z0-9_]+) or `system:<layout>` (opaque, non-empty). */
export declare function parseKeyboard(value: string): KeyboardRef | undefined;
export declare function resolveWs(entries: {
    [lowerTag: string]: WsProps;
}, tag: string): ResolvedWs;
export declare function wsEntries(frontMatter: unknown): {
    [lowerTag: string]: WsProps;
};
/**
 * The writing system an editor should use for a BCP 47 tag: name, font, direction and keyboard.
 * frontMatter is the parsed YAML front matter object (or null). Tags match case-insensitively.
 * Per property the front matter entry wins, then the built-in script defaults; a property with
 * neither is left out (spec L1, "Writing-system resolution", steps 1, 3 and 4).
 */
export declare function resolveWritingSystem(tag: string, frontMatter?: unknown): ResolvedWs;
/**
 * The parsed YAML front matter of a document (null when there is none), for resolveWritingSystem().
 * check() does not return it. `lines` is how many lines the front matter takes.
 */
export declare function parseFrontMatter(src: string): {
    frontMatter: Meta | null;
    lines: number;
};
export type { Meta } from './yaml.js';
/**
 * The keyboard values of the front matter `writing-systems:` block with the line each is on (1-based,
 * counting from the first line of the file), in document order. Found by reading the lines, so check()
 * and fwmd.lua give the same line. Block maps and one-line flow maps (`seh: {keyboard: keyman:x}`) are read.
 */
export declare function scanKeyboards(lines: string[]): {
    tag: string;
    value: string;
    line: number;
}[];
