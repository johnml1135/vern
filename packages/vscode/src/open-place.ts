import { isOfficeFile } from "@vern/extract";
import * as vscode from "vscode";

/**
 * Shows a place of a file. A text file opens in the editor with the range selected. A Word or OpenDocument draft is
 * not a text document (#231): it opens in the program the system uses for it, and the message says which paragraph
 * the place is (a "line" of such a file is its paragraph number, from 1).
 */
export async function openPlace(uri: vscode.Uri, range?: vscode.Range): Promise<void> {
  if (!isOfficeFile(uri.fsPath)) {
    await vscode.window.showTextDocument(uri, {
      ...(range ? { selection: range } : {}),
      viewColumn: vscode.ViewColumn.One,
    });
    return;
  }
  const name = uri.path.slice(uri.path.lastIndexOf("/") + 1);
  void vscode.window.showInformationMessage(
    range
      ? `Vern: opening ${name} in your word processor. The place is paragraph ${range.start.line + 1}.`
      : `Vern: opening ${name} in your word processor.`,
  );
  await vscode.env.openExternal(uri);
}
