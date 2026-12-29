import { parseFrontMatter } from "markdown-it-fwmd/ws";

/** Strips a leading UTF-8 BOM if present. */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Returns true when `text` starts with YAML front matter declaring `fwmd: 1` (or `fwmd: "1"`).
 * Handles a leading UTF-8 BOM and CRLF line endings.
 */
export function hasFwmdMarker(text: string): boolean {
  const { frontMatter } = parseFrontMatter(stripBom(text));
  return frontMatter !== null && frontMatter.fwmd === "1";
}
