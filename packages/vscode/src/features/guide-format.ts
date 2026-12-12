// How the Guide editor reads and formats a working copy. No `vscode` import, so it is tested on its own.
import { canonicalize, GDR_TABLE_STYLES, parse } from "@vern/fwmd";

/**
 * Parse options for every Guide read in the host. `normalize: false`: a working copy is the user's text, so reading
 * or formatting it never changes its Unicode form (#247); comparisons against FieldWorks text normalise on their side.
 */
export const GUIDE_PARSE = { tableStyles: GDR_TABLE_STYLES, normalize: false };

/**
 * The canonical form of a working copy, or undefined when it has errors (markup the reader cannot keep would be
 * lost, so the user fixes it first).
 */
export function formatGuide(text: string): string | undefined {
  if (parse(text, GUIDE_PARSE).findings.some((f) => f.severity === "error")) return undefined;
  return canonicalize(text, GUIDE_PARSE);
}
