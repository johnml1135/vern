export type Meta = {
    [key: string]: string | Meta;
};
/** The source without a byte order mark. Lines and columns are counted without it, as an editor counts them. */
export declare const stripBom: (src: string) => string;
/**
 * A front matter line without its YAML comment: `#` at the start or after whitespace, outside a quoted scalar.
 * A quote opens a scalar only where one can start, so `it's` stays plain text. Twin of strip_comment in fwmd.lua.
 */
export declare function stripComment(line: string): string;
export declare function parseYaml(text: string): Meta;
export declare function splitFrontMatter(src: string): {
    meta: Meta | null;
    body: string;
    lines: number;
};
