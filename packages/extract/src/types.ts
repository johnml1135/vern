/** Offset map from a span's decoded text back to the raw file. All positions are UTF-16 code units. */
export interface OffsetMap {
  /** Sorted `[decodedIndex, rawOffset]` checkpoints (decoded index relative to the span's text). */
  readonly checkpoints: readonly (readonly [number, number])[];
  /** Raw offset of the character that produced the decoded unit at `decodedIndex` (0..text.length). */
  toRaw(decodedIndex: number): number;
  /** Raw range covering the decoded range `[start, end)`, including whole escapes at both ends. */
  rangeToRaw(range: readonly [number, number]): [number, number];
}

/** Decoded prose with a map back to the raw file. */
export interface Span {
  /** Decoded text, what PanGloss receives (O56). */
  readonly text: string;
  /** Raw range `[start, end)` in the file this span came from. */
  readonly raw: readonly [number, number];
  readonly map: OffsetMap;
  /** Ordered language set from declared markup; absent when unknown. */
  readonly languages?: string[];
}

export interface Extractor {
  readonly id: string;
  /** File kinds handled, e.g. `markdown`. */
  readonly kinds: readonly string[];
  extract(raw: string): Span[];
}
