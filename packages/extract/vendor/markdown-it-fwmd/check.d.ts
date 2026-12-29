import type { WsProps } from './ws.js';
export interface Diagnostic {
    code: string;
    severity: 'error' | 'warning' | 'info';
    message: string;
    /** 1-based line of the file, front matter included. */
    line: number;
    /** 1-based last line, only where the problem spans lines and the end is exact. */
    endLine?: number;
    /**
     * 1-based column in UTF-16 code units, and the column just after the last unit of the offending text, on `line`.
     * Given for the token-level rules (fwmd.lang.*, fwmd.ws.undeclared, fwmd.gloss.*, fwmd.ref.unknown,
     * fwmd.link.bad-guid) when the token can be found; never for front matter and version rules.
     * Map to a VS Code range as (line - 1, column - 1) to (line - 1, endColumn - 1).
     */
    column?: number;
    endColumn?: number;
}
export interface CheckOptions {
    /** Diagnostic codes to leave out of the result. */
    ignore?: string[];
    /** Writing-system entries supplied by the host, below front matter (ADR 0005). */
    hostWs?: {
        [tag: string]: WsProps;
    };
}
export declare function check(src: string, options?: CheckOptions): Diagnostic[];
