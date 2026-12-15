/** A zip with its entries stored, not compressed: enough to make small documents for tests and the fixture generator. */
export declare function zipStored(
  entries: {
    name: string;
    data: string | Uint8Array;
  }[],
): Uint8Array;
/**
 * A minimal `.docx`: each paragraph is one `w:p` with its text split over two runs (as Word does after an edit), so a
 * word may straddle a run boundary. A paragraph may be a `{ runs }` list of its own.
 */
export declare function makeDocx(
  paragraphs: (
    | string
    | {
        runs: string[];
      }
  )[],
): Uint8Array;
/** A minimal `.odt`: a heading and paragraphs, each paragraph's text in a `text:span`. */
export declare function makeOdt(paragraphs: string[], heading?: string): Uint8Array;
/** A zip of one deflated part whose directory says it unpacks to `declared` bytes, however many it really does. */
export declare function zipDeflatedLying(
  name: string,
  data: Uint8Array,
  declared: number,
): Uint8Array;
/**
 * A `.docx` that declares its languages the ways Word does: `w:docDefaults` (Latin en-US, complex script ta-IN),
 * a paragraph style `Quote` (based on `Base`, whose `w:val` is sw-KE), a character style `English` (en-GB) and direct
 * `w:lang` on a run. Paragraphs: 1 a Tamil run, 2 Tamil with an English run between, 3 a Swahili paragraph by its
 * style, 4 a run in the English character style, 5 one run holding both Tamil and English words.
 */
export declare function makeMixedDocx(): Uint8Array;
/**
 * An `.odt` with its languages as LibreOffice writes them: a default paragraph style (Tamil, India), a named paragraph
 * style `Swahili` (sw, KE) with a child `SwahiliChild`, and an automatic text style `T1` (en, GB) on a span. Paragraphs:
 * 1 Tamil by the default, 2 Tamil with an English span, 3 Swahili by its style's parent, 4 an English span in
 * a Swahili paragraph.
 */
export declare function makeMixedOdt(): Uint8Array;
