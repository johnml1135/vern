import { fwmdExtractor, markdownExtractor } from "../markdown-extractors.ts";
import { plainTextExtractor } from "../plain.ts";
import type { Extractor } from "../types.ts";
import { type BlockFormat, LIMITS } from "./types.ts";

/**
 * How an extractor's text is cut into blocks. Plain text, Markdown and fwmd are read by blocks; every other format
 * (XML, JSON, code, USFM) is one block of the whole file: the extractor reads it as it always has. Over 100,000
 * characters such a file is not read unless the caller says "check anyway"; USFM has no limit yet (Step 5, with
 * machine.js, gives it blocks).
 */
export function blockFormatOf(extractor: Extractor): BlockFormat {
  if (extractor === plainTextExtractor) return { kind: "plain" };
  if (extractor === markdownExtractor) return { kind: "markdown" };
  if (extractor === fwmdExtractor) return { kind: "fwmd" };
  return {
    kind: "whole",
    extractor,
    limit: extractor.id === "usfm" ? Number.POSITIVE_INFINITY : LIMITS.wholeFileChars,
  };
}
