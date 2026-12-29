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
/**
 * Formats a BCP 47 language tag in RFC 5646 canonical case: lowercase language, variants and private-use/extension
 * subtags; titlecase 4-letter script subtag; uppercase 2-letter region subtag (UN M.49 digits stay as written).
 */
export declare function canonicalizeBcp47(tag: string): string;
/**
 * The script of a BCP 47 tag: the one written in it, else the likely script of its language and region, else of its
 * language. Undefined when neither says (an unknown language, or a private-use tag).
 */
export declare function scriptOfTag(tag: string): string | undefined;
export type WsMatchReason = 'exact' | 'implied-script' | 'region-ignored';
export interface WsMatch {
    /** The matched id, as given; absent when nothing matches. */
    id?: string;
    reason?: WsMatchReason;
    /** When nothing matches, the ids of the same language, sorted. */
    nearMisses: string[];
}
/**
 * Which of `ids` (writing-system tags) a BCP 47 tag uses (spec R-L1-29 to R-L1-31): the same tag ignoring case
 * ('exact'); else one that differs only by the implied script ('implied-script'); else one of the same language,
 * script and remaining subtags with another region, the one without a region when several fit ('region-ignored':
 * borrow its font, direction and keyboard, not its name). The text keeps its own tag in every case.
 */
export declare function matchWritingSystem(tag: string, ids: Iterable<string>): WsMatch;
export declare function resolveWs(entries: {
    [lowerTag: string]: WsProps;
}, tag: string, hostEntries?: {
    [lowerTag: string]: WsProps;
}): ResolvedWs;
export declare function wsEntries(frontMatter: unknown): {
    [lowerTag: string]: WsProps;
};
/**
 * The writing system an editor should use for a BCP 47 tag: name, font, direction and keyboard.
 * frontMatter is the parsed YAML front matter object (or null). Tags match case-insensitively.
 * Per property the matching front matter entry wins (see matchWritingSystem), then the built-in script defaults; a property with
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
