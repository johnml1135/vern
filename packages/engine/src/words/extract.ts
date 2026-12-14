import {
  type CodeExtractors,
  type CodeLanguage,
  type Extraction,
  type Extractor,
  formatFor,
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
    const found = await extractorFor(file, opts.code);
    if (!("extractor" in found)) {
      out.push({ file, ...found });
      continue;
    }
    try {
      out.push({ file, extraction: found.extractor.extract(file.text) });
    } catch (e) {
      out.push({ file, error: `extraction failed: ${reason(e)}` });
    }
  }
  return out;
}
