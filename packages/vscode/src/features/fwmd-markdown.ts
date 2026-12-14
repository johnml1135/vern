// A `.md` file whose front matter says `fwmd: 1` is FWMD: a file name never decides (FWMD R-L1-13). On open the
// document's language becomes `fwmd`, so the Guide checks, the squiggles and the extractor treat it as one.
import * as vscode from "vscode";
import { shouldBeFwmd } from "./fwmd-marker.ts";

/** Sets the language of every open and every newly opened Markdown document that carries the marker. */
export function register(context: vscode.ExtensionContext): void {
  const check = (doc: vscode.TextDocument) => {
    if (doc.uri.scheme !== "file" && doc.uri.scheme !== "untitled") return;
    if (shouldBeFwmd(doc)) void vscode.languages.setTextDocumentLanguage(doc, "fwmd");
  };
  for (const d of vscode.workspace.textDocuments) check(d);
  context.subscriptions.push(vscode.workspace.onDidOpenTextDocument(check));
}
