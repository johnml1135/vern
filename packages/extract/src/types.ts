/** Offset map from a span's decoded text back to the raw file. All positions are UTF-16 code units. */
export interface OffsetMap {
  /** Sorted `[decodedIndex, rawOffset]` checkpoints (decoded index relative to the span's text). */
  readonly checkpoints: readonly (readonly [number, number])[];
  /** Raw offset of the character that produced the decoded unit at `decodedIndex` (0..text.length). */
  toRaw(decodedIndex: number): number;
  /** Raw range covering the decoded range `[start, end)`, including whole escapes at both ends. */
  rangeToRaw(range: readonly [number, number]): [number, number];
}

/**
 * What a span is, so hosts can treat it differently. `prose` (the default when `role` is absent) is
 * running text; `label` a book name, title or heading line; `caption` a figure caption; `note` the body
 * of a footnote or cross reference.
 */
export type SpanRole = "prose" | "label" | "caption" | "note";

/** Decoded prose with a map back to the raw file. */
export interface Span {
  /** Decoded text, what PanGloss receives (O56). */
  readonly text: string;
  /** Raw range `[start, end)` in the file this span came from. */
  readonly raw: readonly [number, number];
  readonly map: OffsetMap;
  /** Ordered language set from declared markup; absent when unknown. */
  readonly languages?: string[];
  /** Absent means `prose`. */
  readonly role?: SpanRole;
}

export type DiagnosticSeverity = "error" | "warning" | "info";

/** Something an extractor noticed about the raw file (malformed markup, an unclosed note); never thrown. */
export interface Diagnostic {
  readonly severity: DiagnosticSeverity;
  /** Stable machine code, `<format>.<problem>`, e.g. `xml.malformed`. */
  readonly code: string;
  /** Raw range `[start, end)` the problem points at; `start === end` for a position. */
  readonly raw: readonly [number, number];
  readonly message: string;
}

/** The result of one extraction: spans in document order plus anything worth telling the user. */
export interface Extraction {
  spans: Span[];
  diagnostics: Diagnostic[];
}

export interface Extractor {
  readonly id: string;
  /** File kinds handled, e.g. `markdown`. */
  readonly kinds: readonly string[];
  extract(raw: string): Extraction;
  /**
   * The same extraction in parts, made one at a time as the caller asks (spans in document order across parts), so a
   * host can yield to its event loop between parts of a large file. Absent: `extract` is the only way.
   */
  parts?(raw: string): Iterable<Extraction>;
}
