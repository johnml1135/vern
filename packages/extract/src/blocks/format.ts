import { fwmdExtractor, markdownExtractor } from "../markdown-extractors.ts";
import { plainTextExtractor } from "../plain.ts";
import type { Extractor } from "../types.ts";
import { usfmExtractor } from "../usfm.ts";
import { type BlockFormat, LIMITS } from "./types.ts";

/**
 * How an extractor's text is cut into blocks. Plain text, Markdown, fwmd, and USFM are read by blocks;
 * every other format (XML, JSON, code) is one block of the whole file: over 100,000 characters such a
 * file is not read unless the caller says "check anyway".
 */
export function blockFormatOf(extractor: Extractor): BlockFormat {
  if (extractor === plainTextExtractor) return { kind: "plain" };
  if (extractor === markdownExtractor) return { kind: "markdown" };
  if (extractor === fwmdExtractor) return { kind: "fwmd" };
  if (extractor === usfmExtractor) return { kind: "usfm" };
  return {
    kind: "whole",
    extractor,
    limit: LIMITS.wholeFileChars,
  };
}
