// A `.md` file whose front matter says `fwmd: 1` is FWMD: a file name never decides (FWMD R-L1-13). On open the
// document's language becomes `fwmd`, so the Guide checks, the squiggles and the extractor treat it as one.
import { hasFwmdMarker } from "@vern/fwmd";
import * as vscode from "vscode";

/** The languages a plain Markdown file may be in before the marker turns it into FWMD. */
const MARKDOWN_LANGUAGES = new Set(["markdown"]);

/** Whether this open document should become FWMD: Markdown text with the marker, not yet in the fwmd language. */
export function shouldBeFwmd(doc: { languageId: string; getText(): string }): boolean {
  return MARKDOWN_LANGUAGES.has(doc.languageId) && hasFwmdMarker(doc.getText());
}

/** Sets the language of every open and every newly opened Markdown document that carries the marker. */
export function register(context: vscode.ExtensionContext): void {
  const check = (doc: vscode.TextDocument) => {
    if (doc.uri.scheme !== "file" && doc.uri.scheme !== "untitled") return;
    if (shouldBeFwmd(doc)) void vscode.languages.setTextDocumentLanguage(doc, "fwmd");
  };
  for (const d of vscode.workspace.textDocuments) check(d);
  context.subscriptions.push(vscode.workspace.onDidOpenTextDocument(check));
}
