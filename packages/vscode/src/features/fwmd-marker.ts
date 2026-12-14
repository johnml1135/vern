// No `vscode` import, so it is unit-tested directly.
import { hasFwmdMarker } from "@vern/fwmd";

/** The languages a plain Markdown file may be in before the marker turns it into FWMD. */
const MARKDOWN_LANGUAGES = new Set(["markdown"]);

/** Whether this open document should become FWMD: Markdown text with the marker, not yet in the fwmd language. */
export function shouldBeFwmd(doc: { languageId: string; getText(): string }): boolean {
  return MARKDOWN_LANGUAGES.has(doc.languageId) && hasFwmdMarker(doc.getText());
}
