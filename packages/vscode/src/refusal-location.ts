/**
 * Structured location of a refused TOML document (`PanGloss #1586`, v0.53.0).
 * Lines and Unicode scalar columns are both 1-based.
 */
export interface RefusalLocation {
  line: number;
  column?: number | undefined;
}

/**
 * Extracts a validated 1-based `{ line, column }` from an engine error or refusal object.
 * Returns `undefined` when `line` is missing or not a positive integer.
 */
export function refusalLocation(
  value: { line?: number | undefined; column?: number | undefined } | undefined,
): RefusalLocation | undefined {
  if (value?.line === undefined || !Number.isInteger(value.line) || value.line < 1) {
    return undefined;
  }
  const column =
    value.column !== undefined && Number.isInteger(value.column) && value.column >= 1
      ? value.column
      : undefined;
  return column !== undefined ? { line: value.line, column } : { line: value.line };
}

/**
 * Converts a 1-based Unicode scalar (`codePoint`) column on `lineText` into a 0-based UTF-16 code
 * unit offset, clamped to `[0, lineText.length]`. Omitted or invalid columns map to `0`.
 */
export function scalarColumnToUtf16Offset(lineText: string, column: number | undefined): number {
  if (column === undefined || !Number.isInteger(column) || column <= 1) return 0;
  let scalar = 1;
  let offset = 0;
  for (const ch of lineText) {
    if (scalar >= column) return offset;
    offset += ch.length;
    scalar++;
  }
  return lineText.length;
}
