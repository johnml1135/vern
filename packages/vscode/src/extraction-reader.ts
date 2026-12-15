// The text extraction of a document, as one shared reader (#468): the language spans and words of a file are found
// once per version for spell, hover, the caret follow and the language lens, instead of once each (#453).
// Nothing is cached here beyond what `OpenDocuments` keeps for a reader: the newest finished read of the current version.
import { extractSource, type SourceFile } from "@vern/engine";
import type { Extraction } from "@vern/extract";
import type { DocumentView, ReaderSpec } from "./open-documents.ts";

/** A document's source file and its extraction (null: a format nothing reads). */
export interface Extracted {
  file: SourceFile;
  extraction: Extraction | null;
}

export interface ExtractionOptions<V extends DocumentView> {
  /** The source file of `text` (path and editor language id): the one place a document becomes a `SourceFile`. */
  source(view: V, text: string): SourceFile;
  /** Code-language grammars for extraction (`loadCodeExtractors`). */
  code?: Parameters<typeof extractSource>[1]["code"];
  /** The extraction failed (not aborted): say why where the person looks. */
  failed(key: string, message: string): void;
}

export function extractionReader<V extends DocumentView>(
  opts: ExtractionOptions<V>,
): ReaderSpec<V, Extracted, void> {
  return {
    name: "extraction",
    async read({ doc, text }, signal) {
      const file = opts.source(doc.view, text);
      const got = await extractSource(file, { ...(opts.code ? { code: opts.code } : {}), signal });
      if (signal.aborted) return undefined;
      if (!got.ok) {
        opts.failed(doc.key, got.error.message);
        return undefined;
      }
      return { file, extraction: got.value };
    },
  };
}
