import {
  applyLanguageRuns,
  type CodeExtractors,
  type CodeLanguage,
  type Extraction,
  type Extractor,
  formatFor,
  type LanguageRun,
} from "@vern/extract";
import { yieldToLoop } from "../internal/util.ts";
import type { SourceFile } from "./types.ts";

const LANGUAGE_NAMES: Record<CodeLanguage, string> = {
  typescript: "TypeScript",
  javascript: "JavaScript",
  python: "Python",
  csharp: "C#",
  rust: "Rust",
};

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A file a reader exists for but could not be read, and why. */
export interface ReadError {
  path: string;
  message: string;
}

/** One file read once: its spans and diagnostics, or why it has none. */
export type Extracted =
  | { file: SourceFile; extraction: Extraction }
  /** No reader for its extension (or no code extractors for a code file). */
  | { file: SourceFile; skipped: true }
  | { file: SourceFile; error: string };

/** The extraction with its spans cut at the languages the file declares (a draft's runs); as it was when none. */
function withLanguages(e: Extraction, runs: readonly LanguageRun[] | undefined): Extraction {
  return runs && runs.length > 0 ? { ...e, spans: applyLanguageRuns(e.spans, runs) } : e;
}

/** No reader is a skip; a reader that cannot start (a grammar that will not load) is an error value. */
async function extractorFor(
  file: SourceFile,
  code: CodeExtractors | undefined,
): Promise<{ extractor: Extractor } | { skipped: true } | { error: string }> {
  const reader = formatFor(file.path, file.languageId, file.text);
  if (!reader) return { skipped: true };
  if ("extractor" in reader) return reader;
  if (!code) return { skipped: true };
  try {
    return { extractor: await code.get(reader.code) };
  } catch (e) {
    return { error: `could not load the ${LANGUAGE_NAMES[reader.code]} grammar: ${reason(e)}` };
  }
}

/**
 * Reads each file once: the one extraction a search's routing and word-finding both use. An abort
 * between files returns the files read so far.
 */
export async function extractFiles(
  files: SourceFile[],
  opts: { code?: CodeExtractors; signal?: AbortSignal; sliceMs?: number } = {},
): Promise<Extracted[]> {
  const out: Extracted[] = [];
  const slice = opts.sliceMs ?? 15;
  let sliceStart = Date.now();
  for (const file of files) {
    if (opts.signal?.aborted) break;
    if (Date.now() - sliceStart >= slice) {
      await yieldToLoop();
      sliceStart = Date.now();
    }
    if (file.refused !== undefined) {
      out.push({ file, error: file.refused });
      continue;
    }
    const found = await extractorFor(file, opts.code);
    if (!("extractor" in found)) {
      out.push({ file, ...found });
      continue;
    }
    try {
      const { extractor } = found;
      if (!extractor.parts) {
        out.push({
          file,
          extraction: withLanguages(extractor.extract(file.text), file.languageRuns),
        });
        continue;
      }
      // A large file comes in parts, and the event loop gets a turn between them (#253).
      const extraction: Extraction = { spans: [], diagnostics: [] };
      for (const part of extractor.parts(file.text)) {
        for (const span of part.spans) extraction.spans.push(span);
        for (const d of part.diagnostics) extraction.diagnostics.push(d);
        // A file cut short is not a file read: it is left out, as an abort between files leaves out the rest.
        if (opts.signal?.aborted) return out;
        if (Date.now() - sliceStart >= slice) {
          await yieldToLoop();
          sliceStart = Date.now();
        }
      }
      out.push({ file, extraction: withLanguages(extraction, file.languageRuns) });
    } catch (e) {
      out.push({ file, error: `extraction failed: ${reason(e)}` });
    }
  }
  return out;
}
